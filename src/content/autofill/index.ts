/**
 * AutofillController: scan -> focus -> ask background -> inline menu -> fill.
 * Secrets: requested per fill via RPC, passed straight to fillForm, never stored.
 */
import { rpc } from '@/lib/rpc';
import {
  classifyField, collectProfileFields, findForms, isVisible, wantsLoginSuggestions, PROFILE_ROLES,
  type DetectedForm, type FieldRole, type FillableEl,
} from './detect';
import { fillField, fillForm, fillSelect } from './fill';
import { hideInlineMenu, showInlineMenu } from './inlineMenu';
import { hideSavePrompt, showSavePrompt } from './savePrompt';
import { deepActiveElement, loginMenuItems, parseFillMessage, planTriggeredFill, profileMenuItems, type FillVia } from './trigger';

/** Field ids on login items; the background owns the real mapping, adjust if it differs. */
const FIELD_USERNAME = 'username';
const FIELD_PASSWORD = 'password';

export class AutofillController {
  private forms: DetectedForm[] = [];
  private observer: MutationObserver | null = null;
  /** Last right-clicked element, so the context-menu fill targets that field. */
  private contextTarget: EventTarget | null = null;
  private readonly doc: Document;

  constructor(deps: { doc?: Document } = {}) {
    this.doc = deps.doc ?? document;
  }

  start(): void {
    this.scan();
    void this.checkPending(); // a form post may have navigated here; the staged login is held in the background
    this.doc.addEventListener('focusin', this.onFocus, true);
    this.doc.addEventListener('submit', this.onSubmit, true);
    this.doc.addEventListener('contextmenu', this.onContextMenu, true);
    if (typeof chrome !== 'undefined') chrome.runtime?.onMessage?.addListener(this.onMessage);
    // SPAs add forms late: rescan on DOM changes (debounced).
    let t: ReturnType<typeof setTimeout> | undefined;
    this.observer = new MutationObserver(() => {
      clearTimeout(t);
      t = setTimeout(() => this.scan(), 250);
    });
    this.observer.observe(this.doc.documentElement, { childList: true, subtree: true });
  }

  stop(): void {
    this.doc.removeEventListener('focusin', this.onFocus, true);
    this.doc.removeEventListener('submit', this.onSubmit, true);
    this.doc.removeEventListener('contextmenu', this.onContextMenu, true);
    if (typeof chrome !== 'undefined') chrome.runtime?.onMessage?.removeListener(this.onMessage);
    this.observer?.disconnect();
    hideInlineMenu();
    hideSavePrompt();
  }

  scan(): DetectedForm[] {
    this.forms = findForms(this.doc);
    return this.forms;
  }

  private formFor(el: HTMLInputElement): DetectedForm | undefined {
    return this.forms.find((f) =>
      [f.username, f.email, f.password, f.otp, ...f.newPassword].includes(el));
  }

  private onFocus = (e: FocusEvent): void => {
    const el = e.composedPath()[0] ?? e.target;
    if (!(el instanceof HTMLInputElement) || !e.isTrusted) return;
    const role = classifyField(el);
    if (this.isProfileContext(el, role)) {
      void this.suggestProfile(el);
      return;
    }
    if (!wantsLoginSuggestions(role)) return;
    let form = this.formFor(el);
    if (!form) {
      this.scan();
      form = this.formFor(el);
    }
    if (!form || form.kind === 'signup') return; // no login suggestions on signup
    void this.suggest(el, form);
  };

  /** Inputs of el's form (or page) with their roles; only visible ones. */
  private siblingRoles(el: HTMLInputElement): Array<{ input: FillableEl; role: FieldRole }> {
    const root: ParentNode = el.form ?? el.closest('form') ?? this.doc;
    return collectProfileFields(root).filter(isVisible).map((input) => ({ input, role: classifyField(input) }));
  }

  /** Card/identity menu: a strong profile field, or email/name inside a form with 2+ profile fields and no credentials. */
  private isProfileContext(el: HTMLInputElement, role: FieldRole): boolean {
    if (!PROFILE_ROLES.has(role)) return false;
    const sib = this.siblingRoles(el);
    if (sib.some((s) => s.role === 'password' || s.role === 'newPassword' || s.role === 'otp')) return false;
    if (role !== 'email' && role !== 'name') return true;
    return sib.filter((s) => PROFILE_ROLES.has(s.role)).length >= 2;
  }

  private async suggestProfile(anchor: HTMLInputElement, triggered = false): Promise<void> {
    let items;
    try {
      ({ items } = await rpc('fill.profiles', {}));
    } catch {
      return; // locked, or insecure origin
    }
    if (!items.length) return;
    const plan = triggered ? planTriggeredFill(items) : { kind: 'menu' as const };
    if (plan.kind === 'fill') return this.fillProfile(anchor, plan.id);
    showInlineMenu(
      anchor,
      profileMenuItems(items),
      (picked) => void this.fillProfile(anchor, picked.id).catch(hideInlineMenu),
    );
  }

  private async fillProfile(anchor: HTMLInputElement, id: string): Promise<void> {
    const { values } = await rpc('fill.profile', { id });
    hideInlineMenu(); // an open menu covers the fields below the anchor; fillForm skips covered fields
    for (const { input, role } of this.siblingRoles(anchor)) {
      const v = (values as Record<string, string | undefined>)[role];
      if (!v || !PROFILE_ROLES.has(role)) continue;
      if (input instanceof HTMLSelectElement) fillSelect(input, role, v);
      else fillField(input, v);
    }
  }

  private async suggest(anchor: HTMLInputElement, form: DetectedForm, triggered = false): Promise<void> {
    let items;
    try {
      ({ items } = await rpc('items.forOrigin', { origin: location.origin }));
    } catch { return; } // locked
    const menu = loginMenuItems(items);
    const plan = triggered ? planTriggeredFill(menu) : { kind: 'menu' as const };
    if (plan.kind === 'fill') return this.fillWith(form, plan.id);
    if (plan.kind === 'none') return;
    showInlineMenu(anchor, menu, (picked) => {
      void this.fillWith(form, picked.id).catch(hideInlineMenu); // locked since the menu opened
    });
  }

  private async fillWith(form: DetectedForm, id: string): Promise<void> {
    const [u, p] = await Promise.all([
      rpc('secret.reveal', { id, fieldId: FIELD_USERNAME }),
      rpc('secret.reveal', { id, fieldId: FIELD_PASSWORD }),
    ]);
    let otp: string | undefined;
    if (form.otp) {
      const t = await rpc('totp.now', { id });
      otp = t.code ?? undefined;
    }
    hideInlineMenu(); // an open menu covers the fields below the anchor; fillForm skips covered fields
    fillForm(form, { username: u.value ?? undefined, password: p.value ?? undefined, otp });
    // u/p/otp go out of scope here; nothing is cached.
  }

  private onContextMenu = (e: MouseEvent): void => {
    if (e.isTrusted) this.contextTarget = e.composedPath()[0] ?? e.target;
  };

  private onMessage = (msg: unknown, sender: chrome.runtime.MessageSender): void => {
    const via = parseFillMessage(msg, sender.id, chrome.runtime.id);
    if (via) void this.fillFromTrigger(via).catch(() => { /* locked / insecure origin: nothing to fill */ });
  };

  /**
   * Context menu / keyboard command: fill the clicked or focused field's form. With no usable field
   * (shortcut pressed on the page), fall back to the first login form in this frame.
   */
  async fillFromTrigger(via: FillVia): Promise<void> {
    // A shortcut reaches every frame; only the one holding focus acts.
    if (via === 'command' && !this.doc.hasFocus()) return;
    const picked = via === 'menu' ? this.contextTarget : deepActiveElement(this.doc);
    const el = picked instanceof HTMLInputElement ? picked : null;
    if (el && this.isProfileContext(el, classifyField(el))) return this.suggestProfile(el, true);
    hideInlineMenu(); // the focus menu covers fields below it, and scan() drops covered fields
    this.scan();
    const own = el ? this.formFor(el) : undefined;
    const anchorOf = (f: DetectedForm) => f.username ?? f.email ?? f.password ?? f.otp;
    const form = own && own.kind !== 'signup'
      ? own
      : this.forms.find((f) => f.kind !== 'signup' && anchorOf(f) && isVisible(anchorOf(f)!));
    if (!form) return;
    await this.suggest(form === own && el ? el : anchorOf(form)!, form, true);
  }

  private onSubmit = (e: Event): void => {
    const target = e.target;
    const form =
      this.forms.find((f) => f.container === target) ??
      this.scan().find((f) => f.container === target);
    if (form) void this.captureOnSubmit(form);
  };

  /**
   * Submit hook: hand the typed credential to the background (it decides new / update / nothing and
   * keeps the password), then ask whether to prompt. Runs for SPA logins (no navigation) too.
   */
  async captureOnSubmit(form: DetectedForm): Promise<void> {
    const password = form.newPassword[0]?.value || form.password?.value || '';
    if (!password) return;
    try {
      await rpc('credentials.stage', { username: form.username?.value ?? '', password });
    } catch { return; }
    setTimeout(() => void this.checkPending(), 800);
  }

  /** Top frame only: show the bar if the background has a staged credential worth saving. */
  private async checkPending(): Promise<void> {
    if (window !== window.top) return;
    try {
      const r = await rpc('credentials.pending', {});
      if (r.action === 'none') return;
      showSavePrompt({ action: r.action, username: r.username, host: r.host }, (accept) => {
        void rpc('credentials.commit', { accept }).catch(() => { /* locked meanwhile: nothing was saved */ });
      });
    } catch { /* locked / background asleep: the staged login expires on its own */ }
  }
}

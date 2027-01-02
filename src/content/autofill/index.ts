/**
 * AutofillController: scan -> focus -> ask background -> inline menu -> fill.
 * Secrets: requested per fill via RPC, passed straight to fillForm, never stored.
 */
import { rpc } from '@/lib/rpc';
import {
  classifyField, collectInputs, collectProfileFields, findForms, isVisible, wantsLoginSuggestions, PROFILE_ROLES,
  type DetectedForm, type FieldRole, type FillableEl,
} from './detect';
import { fillField, fillForm, fillSelect } from './fill';
import { hideInlineMenu, isMenuOpen, showInlineMenu } from './inlineMenu';
import { hideSavePrompt, showSavePrompt } from './savePrompt';
import { menuRequest } from '../passkey/menuRequest';
import { deepActiveElement, loginMenuItems, passkeyMenuItems, typedPassword, parseFillMessage, planTriggeredFill, profileMenuItems, type FillVia } from './trigger';

/** The least a frame may be drawn at for a card or passkey pick: the page around it can shrink it with CSS zoom, unseen from in here. */
async function frameScale(): Promise<number> {
  if (window === window.top) return 0; // here the menu's own size shows it
  return ((await rpc('tab.scale', {}).catch(() => null))?.dpr ?? 1) * 0.6;
}

/** What to ask the background for; it finds the matching field of the item. */
const FIELD_USERNAME = 'username';
const FIELD_PASSWORD = 'password';

export class AutofillController {
  private forms: DetectedForm[] = [];
  private observer: MutationObserver | null = null;
  /** Last right-clicked element, so the context-menu fill targets that field. */
  private contextTarget: EventTarget | null = null;
  private readonly doc: Document;
  /** our own fill moves the focus: that must not open the menu again */
  private filling = false;
  private readonly hookedRoots = new WeakSet<ShadowRoot>();

  constructor(deps: { doc?: Document } = {}) {
    this.doc = deps.doc ?? document;
  }

  start(): void {
    this.scan();
    void this.checkPending(); // a form post may have navigated here; the staged login is held in the background
    this.doc.addEventListener('focusin', this.onFocus, true);
    this.doc.addEventListener('click', this.onClick, true);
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
    this.doc.removeEventListener('click', this.onClick, true);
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

  /** A click on the field that already has the focus: bring the closed menu back. */
  private onClick = (e: MouseEvent): void => {
    if (!isMenuOpen() && e.composedPath()[0] === deepActiveElement(this.doc)) this.onFocus(e);
  };

  private onFocus = (e: Event): void => {
    const el = e.composedPath()[0] ?? e.target;
    if (this.filling || !(el instanceof HTMLInputElement) || !e.isTrusted) return;
    const root = el.getRootNode();
    if (root instanceof ShadowRoot && !this.hookedRoots.has(root)) { // submit events do not leave a shadow tree
      this.hookedRoots.add(root);
      root.addEventListener('submit', this.onSubmit, true);
    }
    const role = classifyField(el);
    if (this.isProfileContext(el, role)) {
      void this.suggestProfile(el);
      return;
    }
    const passkeys = menuRequest() !== undefined && /\bwebauthn\b/.test(el.autocomplete);
    if (!passkeys && !wantsLoginSuggestions(role)) return;
    let form = this.formFor(el);
    if (!form) {
      this.scan();
      form = this.formFor(el);
    }
    if (form?.kind === 'signup') form = undefined; // no login suggestions on signup
    if (form || passkeys) void this.suggest(el, form);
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
    let items, inlineMenu;
    try {
      ({ items, inlineMenu } = await rpc('fill.profiles', {}));
    } catch {
      return; // locked, or insecure origin
    }
    if (!items.length || (!triggered && !inlineMenu)) return;
    const plan = triggered ? planTriggeredFill(items) : { kind: 'menu' as const };
    if (plan.kind === 'fill') return this.fillProfile(anchor, plan.id);
    const scale = await frameScale();
    showInlineMenu(
      anchor,
      profileMenuItems(items),
      (picked) => void this.fillProfile(anchor, picked.id).catch(hideInlineMenu),
      true, // offered on every site, also hostile ones
      scale,
    );
  }

  private async fillProfile(anchor: HTMLInputElement, id: string): Promise<void> {
    const { values } = await rpc('fill.profile', { id });
    hideInlineMenu(); // an open menu covers the fields below the anchor; fillForm skips covered fields
    await this.fill(async () => {
      for (const { input, role } of this.siblingRoles(anchor)) {
        const v = (values as Record<string, string | undefined>)[role];
        if (!v || !PROFILE_ROLES.has(role)) continue;
        if (input instanceof HTMLSelectElement) await fillSelect(input, role, v);
        else await fillField(input, v);
      }
    });
  }

  private async fill(fn: () => Promise<void>): Promise<void> {
    this.filling = true;
    try { await fn(); } finally { this.filling = false; }
  }

  /** `form` undefined: a field only for passkeys. */
  private async suggest(anchor: HTMLInputElement, form: DetectedForm | undefined, triggered = false): Promise<void> {
    let items, inlineMenu, submit: boolean | undefined;
    try {
      ({ items, inlineMenu, submit } = await rpc('items.forOrigin', { origin: location.origin }));
    } catch { return; } // locked
    if (!triggered && !inlineMenu) return;
    const logins = form ? loginMenuItems(items) : [];
    const plan = triggered ? planTriggeredFill(logins) : { kind: 'menu' as const };
    if (form && plan.kind === 'fill') return this.fillWith(form, plan.id, submit);
    if (plan.kind === 'none') return;
    const asked = menuRequest();
    const passkeys = asked ? (await rpc('passkey.candidates', { options: asked.options }).catch(() => ({ items: [] }))).items : [];
    const scale = passkeys.length ? await frameScale() : 0;
    showInlineMenu(anchor, [...passkeyMenuItems(passkeys, navigator.language), ...logins], (picked) => {
      if (asked && passkeys.some((p) => p.id === picked.id)) return asked.pick(picked.id);
      if (form) void this.fillWith(form, picked.id, submit).catch(hideInlineMenu); // locked since the menu opened
    }, passkeys.length > 0, scale); // the pick also approves the passkey: nothing may lie over the menu
  }

  private async fillWith(form: DetectedForm, id: string, submit = false): Promise<void> {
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
    const full = form.kind === 'login' && !!form.password && !!p.value && (!form.username || !!u.value || !!form.username.value);
    await this.fill(() => fillForm(form, { username: u.value ?? undefined, password: p.value ?? undefined, otp }, { submit: submit && full }));
    // u/p/otp go out of scope here; nothing is cached.
  }

  private onContextMenu = (e: MouseEvent): void => {
    if (e.isTrusted) this.contextTarget = e.composedPath()[0] ?? e.target;
  };

  private onMessage = (msg: unknown, sender: chrome.runtime.MessageSender, reply: (r: unknown) => void): void => {
    if (sender.id === chrome.runtime.id && (msg as { type?: unknown } | null)?.type === 'pv:scale') return reply(devicePixelRatio);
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
    // not isVisible: many sites put a "loading" layer over the form before it is submitted
    const filled = collectInputs(form.container).filter((i) => i.offsetWidth > 1 && i.offsetHeight > 1);
    const known = [...form.newPassword, ...(form.password ? [form.password] : [])]; // in case the page has hidden the form already
    const password = typedPassword((filled.length ? filled : known).map((i) => ({ role: classifyField(i), value: i.value })));
    const username = form.username?.value ?? '';
    if (!password && !username) return;
    try {
      await rpc('credentials.stage', { username, password }); // a user name alone: kept for the password step
    } catch { return; }
    if (!password) return;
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

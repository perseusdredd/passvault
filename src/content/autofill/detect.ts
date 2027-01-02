/**
 * Form detection. The heuristics are PURE functions over `FieldLike` (a minimal
 * element shape) so they run in node tests without a DOM. DOM-touching code
 * (`toFieldLike`, `findForms`, `isVisible`) is a thin adapter around them.
 */

import { decideVisible, MIN_OPACITY, type CoverResult } from './visibility';

export type FieldRole =
  | 'username' | 'password' | 'email' | 'newPassword' | 'otp'
  | 'ccNumber' | 'ccExp' | 'ccExpMonth' | 'ccExpYear' | 'ccCvv' | 'ccName'
  | 'name' | 'firstName' | 'middleName' | 'lastName' | 'phone' | 'org'
  | 'address1' | 'address2' | 'city' | 'state' | 'zip' | 'country' | 'unknown';

export type FormKind = 'login' | 'signup' | 'changePassword' | 'otp' | 'unknown';

/** Minimal element shape the heuristics read. */
export interface FieldLike {
  type?: string;
  autocomplete?: string;
  name?: string;
  id?: string;
  placeholder?: string;
  ariaLabel?: string;
  /** Text of an associated <label> / aria-labelledby / preceding text node. */
  labelText?: string;
  maxLength?: number;
}

export interface DetectedForm {
  kind: FormKind;
  container: Element;
  username: HTMLInputElement | null;
  email: HTMLInputElement | null;
  password: HTMLInputElement | null;
  /** extra password inputs: confirm / "new" fields in signup & change flows */
  newPassword: HTMLInputElement[];
  otp: HTMLInputElement | null;
  submit: HTMLElement | null;
}

// ---------------------------------------------------------------- pure part

const norm = (s: string | undefined): string => (s ?? '').toLowerCase().trim();

/** Joined lowercase haystack of every textual hint. */
function hints(f: FieldLike): string {
  return [f.name, f.id, f.placeholder, f.ariaLabel, f.labelText].map(norm).join(' ');
}

const RE = {
  otp: /\b(otp|totp|2fa|mfa|verification[ _-]?code|auth(?:enticator)?[ _-]?code|one[ _-]?time|sms[ _-]?code|passcode)\b|one-time|verif(?:y|ication)[ _-]?code/,
  ccNumber: /card[ _-]?(?:number|no|num)|cc[ _-]?(?:number|num|no)|ccnumber|cardnumber|credit[ _-]?card/,
  ccExp: /\bexp(?:iry|iration|ire)?[ _-]?(?:date|month|year)?\b|valid[ _-]?(?:thru|through|until)|mm\s*\/\s*yy/,
  ccCvv: /\b(cvv|cvc|cvv2|csc|cid)\b|security[ _-]?code|card[ _-]?verification/,
  newPassword: /new[ _-]?pass|confirm[ _-]?pass|pass(?:word)?[ _-]?confirm|re-?type|repeat[ _-]?pass|create[ _-]?pass|choose[ _-]?pass|yeni[ _-]?(?:şifre|sifre|parola)|(?:şifre|sifre|parola)\S*[ _-]*\(?(?:tekrar|onay|doğrula)|tekrar\S*[ _-]?(?:şifre|sifre|parola)|neues[ _-]?(?:passwort|kennwort)|nouveau[ _-]?mot|nueva[ _-]?contrase/,
  password: /pass(?:word|wd|phrase)?|pwd|kennwort|contrase|mot[ _-]?de[ _-]?passe|şifre|sifre|parola/,
  email: /e-?mail|mail[ _-]?address/,
  username: /user(?:name|[ _-]?id)?|login|account|uname|handle|identifier|customer[ _-]?id|member|kullan[ıi]c[ıi]/,
  name: /(?:first|last|full|given|family|sur)[ _-]?name|\bname\b/,
  ccName: /card[ _-]?holder|name[ _-]?on[ _-]?(?:the[ _-]?)?card|cc[ _-]?name|card[ _-]?name/,
  ccExpMonth: /exp\w*[ _-]?month|\bmonth\b|\bmm\b/,
  ccExpYear: /exp\w*[ _-]?year|\byear\b|\byy(?:yy)?\b/,
  firstName: /first[ _-]?name|given[ _-]?name|\bfname\b|forename/,
  middleName: /middle[ _-]?name|additional[ _-]?name/,
  lastName: /last[ _-]?name|family[ _-]?name|sur[ _-]?name|\blname\b/,
  phone: /phone|mobile|\btel\b|telefon|\bgsm\b/,
  zip: /\bzip|post(?:al)?[ _-]?code|postcode|posta[ _-]?kodu/,
  city: /\bcity\b|\btown\b|[sş]ehir/,
  state: /\bstate\b|province|region|\bcounty\b/,
  country: /country|\bnation\b|[uü]lke/,
  org: /company|organi[sz]ation|\borg\b|employer|firma|[sş]irket/,
  address2: /(?:address|addr|street|adres)[ _-]?(?:line)?[ _-]?(?:2|two)\b|\bapt\b|\bsuite\b|\bunit\b|line[ _-]?2/,
  address1: /address|street|\baddr\b|adres/,
} as const;

/** autocomplete tokens may be space-separated, with section-/shipping prefixes. */
function acTokens(f: FieldLike): string[] {
  return norm(f.autocomplete).split(/\s+/).filter(Boolean);
}

const NON_TEXT = ['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image', 'reset', 'range', 'color'];

/**
 * Classify one field. Order = signal strength:
 * 1. autocomplete tokens (author intent), 2. input type, 3. name/id/placeholder/
 * aria-label/label heuristics.
 */
export function classifyFieldLike(f: FieldLike): FieldRole {
  const type = norm(f.type) || 'text';
  const toks = acTokens(f);
  const has = (t: string) => toks.includes(t);

  // 1. autocomplete tokens
  if (has('one-time-code')) return 'otp';
  if (has('new-password')) return 'newPassword';
  if (has('current-password')) return 'password';
  if (has('cc-number')) return 'ccNumber';
  if (has('cc-exp-month')) return 'ccExpMonth';
  if (has('cc-exp-year')) return 'ccExpYear';
  if (has('cc-exp')) return 'ccExp';
  if (has('cc-csc')) return 'ccCvv';
  if (has('cc-name') || has('cc-given-name') || has('cc-family-name')) return 'ccName';
  if (has('username')) return 'username';
  if (has('email')) return 'email';
  if (has('given-name')) return 'firstName';
  if (has('family-name')) return 'lastName';
  if (has('additional-name')) return 'middleName';
  if (has('name')) return 'name';
  if (has('tel') || has('tel-national')) return 'phone';
  if (has('organization')) return 'org';
  if (has('address-line2')) return 'address2';
  if (has('address-line1') || has('street-address')) return 'address1';
  if (has('address-level2')) return 'city';
  if (has('address-level1')) return 'state';
  if (has('postal-code')) return 'zip';
  if (has('country') || has('country-name')) return 'country';

  // non-text controls never carry credentials
  if (NON_TEXT.includes(type)) return 'unknown';

  // 2. input type
  const h = hints(f);
  if (type === 'password') {
    // sites also mask card codes and one-time codes ("passcode" alone stays a password)
    if (RE.ccCvv.test(h)) return 'ccCvv';
    if (RE.otp.test(h.replace(/passcode/g, '')) && !RE.password.test(h)) return 'otp';
    return RE.newPassword.test(h) ? 'newPassword' : 'password';
  }
  if (type === 'email') return 'email';
  // type=tel is also used for its number keypad: a name that says otherwise wins
  if (type === 'tel' && (RE.phone.test(h) || ![RE.ccCvv, RE.ccName, RE.ccNumber, RE.ccExp, RE.otp].some((re) => re.test(h)))) return 'phone';

  // 3. text heuristics (most specific first)
  if (!h.trim()) return 'unknown';
  if (RE.ccCvv.test(h)) return 'ccCvv';
  if (RE.ccName.test(h)) return 'ccName';
  if (RE.ccNumber.test(h)) return 'ccNumber';
  if (RE.ccExp.test(h)) {
    if (RE.ccExpMonth.test(h)) return 'ccExpMonth';
    if (RE.ccExpYear.test(h)) return 'ccExpYear';
    return 'ccExp';
  }
  if (RE.otp.test(h)) return 'otp';
  if (RE.newPassword.test(h)) return 'newPassword';
  if (RE.email.test(h)) return 'email';
  if (RE.phone.test(h)) return 'phone';
  if (RE.zip.test(h)) return 'zip';
  if (RE.city.test(h)) return 'city';
  if (RE.state.test(h)) return 'state';
  if (RE.country.test(h)) return 'country';
  if (RE.org.test(h)) return 'org';
  if (RE.address2.test(h)) return 'address2';
  if (RE.address1.test(h)) return 'address1';
  if (RE.firstName.test(h)) return 'firstName';
  if (RE.middleName.test(h)) return 'middleName';
  if (RE.lastName.test(h)) return 'lastName';
  if (RE.username.test(h)) return 'username';
  if (RE.password.test(h)) return 'password'; // text input styled as "show password"
  if (RE.name.test(h)) return 'name';
  // single-digit boxes are a classic split-OTP input
  if (f.maxLength === 1 && /digit|code|pin/.test(h)) return 'otp';
  return 'unknown';
}

/** Pure form-kind decision from the roles present + optional text hints. */
export function classifyFormKind(
  roles: readonly FieldRole[],
  opts: { submitText?: string; formHints?: string } = {},
): FormKind {
  const count = (r: FieldRole) => roles.filter((x) => x === r).length;
  const pw = count('password');
  const npw = count('newPassword');
  const text = `${norm(opts.submitText)} ${norm(opts.formHints)}`;
  const signupText = /sign[ _-]?up|register|create (?:an )?account|join|kay[ıi]t/.test(text);
  const changeText = /change[ _-]?pass|update[ _-]?pass|reset[ _-]?pass/.test(text);

  if (npw > 0 && pw > 0) return 'changePassword'; // current + new
  if (changeText && (npw > 0 || pw > 0)) return 'changePassword';
  if (npw > 0) return 'signup';
  if (pw >= 2) return 'signup'; // password + confirm typed as plain password
  if (pw === 1 && signupText) return 'signup';
  if (pw === 1) return 'login';
  if (count('otp') > 0) return 'otp';
  if (count('username') + count('email') > 0 && !signupText) return 'login'; // identifier-first step
  return 'unknown';
}

/** Roles filled from card / identity items (not origin-bound; user picks in the menu). */
export const PROFILE_ROLES: ReadonlySet<FieldRole> = new Set<FieldRole>([
  'ccNumber', 'ccExp', 'ccExpMonth', 'ccExpYear', 'ccCvv', 'ccName', 'name', 'firstName',
  'middleName', 'lastName', 'phone', 'org', 'address1', 'address2', 'city', 'state', 'zip',
  'country', 'email',
]);

/** Roles worth showing the inline menu on. */
export function wantsLoginSuggestions(role: FieldRole): boolean {
  return role === 'username' || role === 'password' || role === 'email';
}

// ----------------------------------------------------------------- DOM part

export type FillableEl = HTMLInputElement | HTMLSelectElement;

/** Adapt a real element to the pure shape. */
export function toFieldLike(el: FillableEl): FieldLike {
  const input = el instanceof HTMLInputElement ? el : null;
  return {
    type: el.type,
    autocomplete: el.getAttribute('autocomplete') ?? '',
    name: el.name,
    id: el.id,
    placeholder: input?.placeholder,
    ariaLabel: el.getAttribute('aria-label') ?? '',
    labelText: labelTextFor(el),
    maxLength: input && input.maxLength > 0 ? input.maxLength : undefined,
  };
}

function labelTextFor(el: FillableEl): string {
  const parts: string[] = [];
  try {
    el.labels?.forEach((l) => parts.push(l.textContent ?? ''));
  } catch { /* detached / unsupported */ }
  const by = el.getAttribute('aria-labelledby');
  if (by) {
    const root = el.getRootNode() as Document | ShadowRoot;
    for (const id of by.split(/\s+/)) parts.push(root.getElementById?.(id)?.textContent ?? '');
  }
  if (parts.every((p) => !p.trim())) {
    // nearby text: previous sibling
    parts.push(el.previousElementSibling?.textContent ?? el.previousSibling?.textContent ?? '');
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

export function classifyField(el: FillableEl): FieldRole {
  return classifyFieldLike(toFieldLike(el));
}

/** Effective opacity: product over the element and its ancestors (incl. shadow hosts). */
function effectiveOpacity(el: HTMLElement, view: Window): number {
  let o = 1;
  let n: Node | null = el;
  while (n) {
    if (n instanceof Element) o *= Number.parseFloat(view.getComputedStyle(n).opacity || '1');
    n = n.parentNode ?? (n instanceof ShadowRoot ? n.host : null);
    if (o < MIN_OPACITY) break;
  }
  return o;
}

function coverAt(el: HTMLElement, rect: DOMRect, view: Window): CoverResult {
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  if (x < 0 || y < 0 || x >= view.innerWidth || y >= view.innerHeight) return 'unknown';
  const root = el.getRootNode() as Partial<DocumentOrShadowRoot>;
  const top = (root.elementFromPoint ? root : el.ownerDocument).elementFromPoint?.(x, y);
  if (!top) return 'unknown';
  if (top === el || el.contains(top)) return 'self';
  if ((el instanceof HTMLInputElement || el instanceof HTMLSelectElement) && el.labels && [...el.labels].some((l) => l === top || l.contains(top))) {
    return 'self';
  }
  return 'covered';
}

/**
 * Real-DOM visibility: size, opacity, off-screen, clip and "covered by another
 * element" (elementFromPoint at the center). Decision logic lives in decideVisible.
 */
export function isVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const view = el.ownerDocument.defaultView;
  if (!view) return false;
  const cs = view.getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  return decideVisible({
    rect,
    scrollX: view.scrollX,
    scrollY: view.scrollY,
    opacity: effectiveOpacity(el, view),
    display: cs.display,
    visibility: cs.visibility,
    clip: cs.clip,
    clipPath: cs.clipPath,
    cover: coverAt(el, rect, view),
  });
}

function collect<T extends Element>(root: ParentNode, sel: string, out: T[]): T[] {
  root.querySelectorAll<T>(sel).forEach((i) => out.push(i));
  root.querySelectorAll('*').forEach((host) => {
    const sr = host.shadowRoot; // null for closed roots
    if (sr) collect(sr, sel, out);
  });
  return out;
}

/** Collect inputs under root, descending into open shadow roots. */
export function collectInputs(root: ParentNode): HTMLInputElement[] {
  return collect<HTMLInputElement>(root, 'input', []);
}

/** Inputs + selects (card expiry, country, state) for card/identity fills. */
export function collectProfileFields(root: ParentNode): FillableEl[] {
  return collect<FillableEl>(root, 'input, select', []);
}

/** Group fields into forms (explicit <form>, else per shadow host / page). */
export function findForms(root: ParentNode): DetectedForm[] {
  const fallback: Element =
    (root as Document).documentElement ?? (root as ShadowRoot).host ?? (root as Element);
  const groups = new Map<Element, HTMLInputElement[]>();
  for (const input of collectInputs(root)) {
    const rn = input.getRootNode();
    const loose = rn instanceof ShadowRoot ? rn.host : fallback;
    const key = input.form ?? input.closest('form') ?? loose;
    const arr = groups.get(key) ?? [];
    arr.push(input);
    groups.set(key, arr);
  }

  const forms: DetectedForm[] = [];
  for (const [container, inputs] of groups) {
    const form = buildForm(container, inputs);
    if (form) forms.push(form);
  }
  return forms;
}

function buildForm(container: Element, inputs: HTMLInputElement[]): DetectedForm | null {
  const roles = inputs.filter(isVisible).map((i) => ({ i, role: classifyField(i) }));
  const pick = (r: FieldRole) => roles.find((x) => x.role === r)?.i ?? null;

  const password = pick('password');
  const newPassword = roles.filter((x) => x.role === 'newPassword').map((x) => x.i);
  const otp = pick('otp');
  const email = pick('email');
  const username = pick('username') ?? email;
  if (!password && !newPassword.length && !otp && !username) return null;

  const submit = findSubmit(container, roles.map((x) => x.i));
  const kind = classifyFormKind(
    roles.map((x) => x.role),
    {
      submitText: submit?.textContent ?? (submit as HTMLInputElement | null)?.value,
      formHints: [container.id, container.getAttribute('name'), container.getAttribute('action')].join(' '),
    },
  );
  if (kind === 'unknown') return null;
  return { kind, container, username, email, password, newPassword, otp, submit };
}

/** A button that submits its form (the default type of <button>), or one that says "sign in" / "next". */
export function isSignInButton(b: HTMLElement): boolean {
  const { form, type } = b as HTMLButtonElement;
  return (!!form && type === 'submit') || saysSignIn(b);
}
const saysSignIn = (b: HTMLElement): boolean => {
  const text = norm(`${b.textContent ?? ''} ${(b as HTMLButtonElement).value ?? ''} ${b.getAttribute('aria-label') ?? ''}`);
  return SIGN_IN_TEXT.test(text) && !OTHER_WAY.test(text);
};
/** names signing in, but is another way in ("Continue with Google"), help, or the way from a sign-up to the sign-in page */
const OTHER_WAY = /\b(with|using|by|ile|qr|passkey|guest|misafir|another|other|cannot|trouble|help|already|zaten)\b|\bcan.?t\b|ba[sş]ka|yapam|sorun|var m[ıi]|have an account/;
/** untyped buttons in a sign-in form that do something else: the eye, another way in, a lost password */
const OTHER_BUTTON = /\b(with|ile|show|hide|eye|gizle|forgot|reset|generate|yenile)\b|g[oö]ster|unuttum|s[ıi]f[ıi]rla|vergessen|oubli/;
const SIGN_IN_TEXT = /\b(sign|log)[ -]?(in|on)\b|giri[sş]|oturum a[cç]|\b(continue|next|submit|devam|ileri)\b/;

/**
 * Submit guess: a button the page marked as submit, else one after the last text field that says so. Every <button> without a
 * type submits too, also an eye or "Continue with Google", so that alone comes last. Buttons of other forms do not count.
 * "Remember me" may follow the button, but below it is the better guess for one that does not say what it does.
 */
export function findSubmit(container: Element, inputs: HTMLInputElement[]): HTMLElement | null {
  const buttons = [...container.querySelectorAll<HTMLElement>('button, input[type="submit"], [role="button"]')].filter((b) => {
    const { form } = b as HTMLButtonElement;
    return (!form || form === container) && isVisible(b);
  });
  const following = (last: HTMLInputElement | undefined) =>
    last ? buttons.filter((b) => last.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) : [];
  const after = following(inputs.filter((i) => i.type !== 'checkbox' && i.type !== 'radio').at(-1));
  const below = [...following(inputs.at(-1)), ...after];
  const marked = (b: HTMLElement) => !!(b as HTMLButtonElement).form && b.getAttribute('type')?.toLowerCase() === 'submit';
  const submits = (b: HTMLElement) => !!(b as HTMLButtonElement).form && (b as HTMLButtonElement).type === 'submit';
  const worded = (b: HTMLElement) => submits(b) && /\p{L}{2}/u.test(b.textContent ?? '') && !OTHER_BUTTON.test(norm(b.textContent ?? ''));
  // one that only runs a script counts above the form's own button ("Log in", "Sign up"), not below it ("Sign up", "Log in")
  const own = after.findIndex(worded);
  const scripted = after.findIndex(saysSignIn);
  return after.find(marked) ?? after.find((b) => submits(b) && saysSignIn(b))
    ?? (own < 0 || scripted < own ? after[scripted] : undefined) ?? buttons.find(marked)
    ?? below.find(worded) ?? below.find(submits) ?? below[0] ?? buttons[0] ?? null;
}

/**
 * Filling. Frameworks (React/Vue/Angular) track values via their own setters and
 * ignore plain `el.value = x`, so we call the PROTOTYPE's native setter, then
 * dispatch bubbling `input` and `change` events.
 *
 * isTrusted note: events we dispatch have `isTrusted === false`; pages may
 * distrust them, so fills should only happen after a real user gesture
 * (a pick in our inline menu) and never silently on page load.
 * Secrets passed in live only for the duration of the call; never log them.
 */
import { collectInputs, isVisible, type DetectedForm, type FieldRole, type FillableEl } from './detect';
import { pickOption } from './selectMatch';

export interface FillCredentials {
  username?: string;
  password?: string;
  otp?: string;
}

export interface FillOptions {
  submit?: boolean;
}

export function fillField(el: FillableEl, value: string): void {
  const setter =
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, 'value')?.set ??
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  el.focus({ preventScroll: true });
  // checked after the focus: some sites keep a field readonly until then
  if (el.disabled || (el instanceof HTMLInputElement && el.readOnly)) return;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
}

/** Select the option matching value (by value or visible text); no-op when none matches. */
export function fillSelect(el: HTMLSelectElement, role: FieldRole, value: string): void {
  const opts = [...el.options];
  const i = pickOption(opts.map((o) => ({ value: o.value, text: o.text })), role, value);
  if (i >= 0 && el.selectedIndex !== i) fillField(el, opts[i]!.value);
}

export function fillForm(form: DetectedForm, creds: FillCredentials, opts: FillOptions = {}): void {
  // Re-check at fill time: layout may have changed since the scan (L3/L6).
  const put = (el: HTMLInputElement | null, v: string | undefined) => {
    if (el && v && isVisible(el)) fillField(el, v);
  };
  put(form.username, creds.username);
  const pw = creds.password;
  if (pw) {
    if (form.password) put(form.password, pw);
    else form.newPassword.forEach((p) => put(p, pw));
  }
  // one box per digit: spread the code over the boxes
  const boxes = form.otp?.maxLength === 1 ? collectInputs(form.container).filter((i) => i.maxLength === 1 && isVisible(i)) : [];
  if (creds.otp && boxes.length >= creds.otp.length) [...creds.otp].forEach((c, i) => put(boxes[i]!, c));
  else put(form.otp, creds.otp);
  if (opts.submit) submitForm(form);
}

function submitForm(form: DetectedForm): void {
  if (form.submit) {
    form.submit.click();
    return;
  }
  if (form.container instanceof HTMLFormElement) form.container.requestSubmit();
}

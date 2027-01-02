import type { ConsentMessage, ConsentRequest } from '@/lib/consent';
import { applyLastLook, applyLook } from '@/lib/look';
import { rpc } from '@/lib/rpc';
import { DEFAULT_LOCALE, fmt, normalizeLocale, type Locale } from '@/lib/i18n';
import { t } from './strings';
import { parseRequestId, formatRequest, buildResult } from './logic';
import '@/lib/theme.css';
import './styles.css';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text; // textContent only: page-supplied strings never become HTML
  return e;
}

async function loadLocale(): Promise<Locale> {
  try {
    const r = await rpc('settings.get', {});
    applyLook(r.settings);
    return normalizeLocale(r.settings.locale);
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function mount(root: HTMLElement): void {
  applyLastLook();
  const localeP = loadLocale();
  const id = parseRequestId(window.location.search);
  if (!id) { void localeP.then((l) => root.replaceChildren(el('p', 'pv-msg', t('invalidRequest', l)))); return; }
  const msg: ConsentMessage = { __pvConsent: 'pull', id };
  chrome.runtime.sendMessage(msg).then(
    async (resp: ConsentMessage | undefined) => {
      const locale = await localeP;
      if (resp && resp.__pvConsent === 'request') render(root, resp.request, locale);
      else root.replaceChildren(el('p', 'pv-msg', t('notFound', locale)));
    },
    async () => root.replaceChildren(el('p', 'pv-msg', t('noBackground', await localeP))),
  );
}

function accountPicker(accounts: Array<{ id: string; label: string }>, legend: string, onPick: (id: string) => void): HTMLElement {
  const box = el('fieldset', 'pv-accounts');
  box.append(el('legend', 'pv-label', legend));
  accounts.forEach((a, i) => {
    const label = el('label', 'pv-account');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'account';
    radio.checked = i === 0;
    radio.addEventListener('change', () => onPick(a.id));
    label.append(radio, el('span', undefined, a.label));
    box.append(label);
  });
  return box;
}

function render(root: HTMLElement, req: ConsentRequest, locale: Locale): void {
  const v = formatRequest(req, locale);
  const card = el('div', 'pv-card');
  card.append(el('h1', undefined, v.title), el('div', 'pv-site', v.site), el('div', 'pv-origin', v.origin));
  if (v.rpNote) card.append(el('div', 'pv-note', v.rpNote));
  if (v.embedded) card.append(el('div', 'pv-warn', v.embedded));
  let accountId = v.accounts[0]?.id;
  if (v.accounts.length > 1) card.append(accountPicker(v.accounts, t('chooseAccount', locale), (picked) => { accountId = picked; }));
  else if (v.account) card.append(el('div', 'pv-account', fmt(t('account', locale), { account: v.account })));

  const pw = el('input');
  pw.type = 'password';
  pw.autocomplete = 'off';
  pw.placeholder = t('passwordPlaceholder', locale);
  card.append(
    el('label', 'pv-label', t(v.locked ? 'lockedLabel' : v.needsPassword ? 'passwordLabel' : 'passwordOptionalLabel', locale)),
    pw,
    el('div', 'pv-note', t(v.locked ? 'lockedHint' : 'stepUpHint', locale)),
  );

  const err = el('div', 'pv-err');
  const approve = el('button', 'pv-btn pv-approve', t(v.locked ? 'unlockApprove' : 'approve', locale));
  const deny = el('button', 'pv-btn pv-deny', t('deny', locale));
  const row = el('div', 'pv-row');
  row.append(deny, approve);
  card.append(err, row);

  let done = false;
  const finish = (approved: boolean): void => {
    if (done) return;
    if (approved && v.locked && pw.value.length === 0) { pw.focus(); return; } // unlocking needs the password
    done = true;
    const result = buildResult(req.id, approved, pw.value, accountId);
    pw.value = ''; // clear immediately; the background verifies and never stores/logs it
    const out: ConsentMessage = { __pvConsent: 'result', result };
    void chrome.runtime.sendMessage(out).finally(() => window.close());
  };
  approve.addEventListener('click', () => finish(true));
  deny.addEventListener('click', () => finish(false));
  pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(true); });
  // Closing the window without choosing must be treated by the background as deny (windows.onRemoved).
  root.replaceChildren(card);
  (v.needsPassword ? pw : deny).focus();
}

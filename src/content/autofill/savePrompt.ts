/**
 * "Save / update password?" bar. Closed shadow root, textContent only, trusted clicks only.
 * It never receives the password: the background holds it and commits on Accept.
 */
import type { Dict } from '@/lib/i18n';

export interface SavePromptInfo { action: 'new' | 'update'; username: string; host: string }

export const SAVE_PROMPT_DICT = {
  new: { tr: 'Bu giriş PassVault\'a kaydedilsin mi?', en: 'Save this login to PassVault?' },
  update: { tr: 'Kayıtlı parola güncellensin mi?', en: 'Update the saved password?' },
  save: { tr: 'Kaydet', en: 'Save' },
  upd: { tr: 'Güncelle', en: 'Update' },
  no: { tr: 'Şimdi değil', en: 'Not now' },
} as const satisfies Dict;

// Page context has no settings access, so the bar follows the browser language.
const L = globalThis.navigator?.language?.toLowerCase().startsWith('tr') ? 'tr' : 'en';
const T = SAVE_PROMPT_DICT;

const CSS = `
:host{all:initial}
.bar{position:fixed;top:12px;right:12px;z-index:2147483647;width:300px;box-sizing:border-box;padding:12px;
 background:#fff;color:#09090b;font:13px/1.4 system-ui,sans-serif;border-radius:12px;
 box-shadow:0 0 0 1px rgba(0,0,0,.1),0 8px 24px rgba(0,0,0,.18);display:flex;flex-direction:column;gap:8px}
.t{font-weight:600}.s{color:#71717a;overflow-wrap:anywhere}
.row{display:flex;gap:8px;justify-content:flex-end}
button{font:inherit;font-weight:500;border-radius:8px;padding:6px 12px;cursor:pointer;border:1px solid #e4e4e7;background:#fff;color:inherit}
button.p{background:#18181b;border-color:#18181b;color:#fafafa}
@media (prefers-color-scheme:dark){.bar{background:#1c1c1f;color:#fafafa;box-shadow:0 0 0 1px rgba(255,255,255,.1),0 8px 24px rgba(0,0,0,.5)}
 .s{color:#a1a1aa}button{background:#27272a;border-color:#3f3f46}button.p{background:#fafafa;border-color:#fafafa;color:#09090b}}`;

let current: HTMLElement | null = null;
export function hideSavePrompt(): void { current?.remove(); current = null; }

export function showSavePrompt(info: SavePromptInfo, onChoice: (accept: boolean) => void): void {
  hideSavePrompt();
  const host = document.createElement('passvault-save');
  host.style.setProperty('all', 'initial', 'important');
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = CSS;
  const bar = document.createElement('div');
  bar.className = 'bar';
  bar.setAttribute('role', 'alertdialog');
  const title = document.createElement('div');
  title.className = 't';
  title.textContent = info.action === 'update' ? T.update[L] : T.new[L];
  const sub = document.createElement('div');
  sub.className = 's';
  sub.textContent = `${info.username || '—'} · ${info.host}`; // textContent only: values come from the page
  const row = document.createElement('div');
  row.className = 'row';
  const done = (accept: boolean) => (e: Event) => {
    if (!e.isTrusted) return; // a page script cannot click for the user
    clearTimeout(timer);
    hideSavePrompt();
    onChoice(accept);
  };
  const no = document.createElement('button');
  no.textContent = T.no[L];
  no.onclick = done(false);
  const yes = document.createElement('button');
  yes.className = 'p';
  yes.textContent = info.action === 'update' ? T.upd[L] : T.save[L];
  yes.onclick = done(true);
  row.append(no, yes);
  bar.append(title, sub, row);
  root.append(style, bar);
  (document.body ?? document.documentElement).appendChild(host);
  current = host;
  const timer = setTimeout(() => { if (current === host) { hideSavePrompt(); onChoice(false); } }, 30_000);
}

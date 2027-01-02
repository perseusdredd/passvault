import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowLeft, Settings } from 'lucide-react';
import { installChromeShim } from './chrome-shim';
import { localDay, runDailyBackup } from './backup';
import { DEFAULT_HOTKEY, HOTKEY_KEY } from '@/lib/hotkey';
import { installExternalLinks, isReloadKey, wantsContextMenu } from './links';
import { waitForTab } from './oneTab';
import './desktop.css';

// before the storage is read: a tab that takes over must start from what the other one saved last
if (document.documentElement.dataset.pvWeb) {
  await waitForTab(document.getElementById('app')!, navigator.language.toLowerCase().startsWith('tr') ? 'tr' : 'en');
}
await installChromeShim();
// Imports after the shim: these modules read `chrome` at call time, but keep the order explicit.
const [{ startBackground }, { mount: mountPopup }] = await Promise.all([import('@/background'), import('@/popup/mount')]);
const invoke = (globalThis as unknown as { __TAURI_INTERNALS__?: { invoke(cmd: string, args?: object): Promise<unknown> } }).__TAURI_INTERNALS__?.invoke;
await startBackground({
  // web app (served by the sync server): its CSP allows only same-origin requests, so breach checks go through the server
  ...(document.documentElement.dataset.pvWeb ? { hibpRangeUrl: '/v1/hibp/range/' } : {}),
  // Daily encrypted backup (Documents\PassVault Backups); a failure must never break unlocking.
  onUnlocked: invoke
    ? (store, pw) => void runDailyBackup(pw, { store, today: localDay(), write: (name, data) => invoke('write_backup', { name, data }) })
      .catch((e) => console.error('backup failed', e))
    : undefined,
});

// Tray menu "Lock" (src-tauri main.rs lock_vault) calls this.
(window as unknown as { __pvLock?: () => Promise<void> }).__pvLock = async () => {
  await chrome.runtime.sendMessage({ __passvault: true, method: 'vault.lock', payload: {} });
};

// Website links: WebView2 refuses new windows, so http(s) links open in the default browser.
if (invoke) installExternalLinks((url) => { void invoke('open_url', { url }).catch((e) => console.warn('link not opened', e)); });
// A WebView reload restarts the whole app (vault locked, unsaved edits lost): not by accident in the desktop window.
if (invoke) window.addEventListener('keydown', (e) => { if (isReloadKey(e)) e.preventDefault(); }, true);
// Its right-click menu also offers reload/back/print: keep it only for text fields and selected text.
if (invoke) window.addEventListener('contextmenu', (e) => { if (!wantsContextMenu(e.target, String(window.getSelection() ?? ''))) e.preventDefault(); }, true);

// Show/hide hotkey chosen in Settings (default Ctrl+Shift+Space); another app may own it, then only the tray works.
if (invoke) void invoke('set_hotkey', { accel: localStorage.getItem(HOTKEY_KEY) ?? DEFAULT_HOTKEY }).catch((e) => console.warn('hotkey not registered', e));

const host = document.getElementById('app')!;
const views = [document.createElement('div'), document.createElement('div')] as const;
views.forEach((v) => host.appendChild(v));
// behind Settings the vault stays mounted; its window shortcuts, added later than this one, must not act on keys meant for Settings
window.addEventListener('keydown', (e) => { if (views[0].hidden) e.stopImmediatePropagation(); });
let popupRoot = mountPopup(views[0]);
// Settings code loads and mounts on first open, not at startup (task 22).
let optionsRoot: { unmount(): void } | undefined;
views[1].hidden = true;

// Desktop has no browser "options page" entry, so a small switch reaches import/export, sync, etc.
const btn = document.createElement('button');
btn.id = 'pv-settings';
btn.className = 'btn btn-sm';
btn.title = 'Ayarlar / Settings';
btn.setAttribute('aria-label', 'Ayarlar / Settings');
document.body.appendChild(btn);
const icon = createRoot(btn);
const draw = (options: boolean) => icon.render(createElement(options ? ArrowLeft : Settings, { size: 16 }));
draw(false);
btn.onclick = async () => {
  const toOptions = views[1].hidden;
  views[0].hidden = toOptions;
  views[1].hidden = !toOptions;
  // Back from settings: remount the vault view so it reloads (e.g. after an import).
  if (!toOptions) { popupRoot.unmount(); popupRoot = mountPopup(views[0]); }
  // Into settings: remount so lock-dependent parts (vaults, alias key status) reflect the current state.
  else { optionsRoot?.unmount(); optionsRoot = (await import('@/options/mount')).mount(views[1]); }
  draw(toOptions);
};

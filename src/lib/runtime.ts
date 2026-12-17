/** Where the UI runs: the browser extension, the desktop app (Tauri shim) or the web app (/app/). */
export type Runtime = 'extension' | 'desktop' | 'web';

export function detectRuntime(runtimeId: string | undefined, webFlag: string | undefined): Runtime {
  if (webFlag) return 'web'; // web/index.html sets data-pv-web (it runs the desktop shim too)
  if (runtimeId === 'passvault-desktop') return 'desktop'; // desktop/chrome-shim.ts
  return 'extension';
}

export const currentRuntime = (): Runtime =>
  detectRuntime(
    typeof chrome !== 'undefined' ? chrome.runtime?.id : undefined,
    typeof document !== 'undefined' ? document.documentElement.dataset.pvWeb : undefined,
  );

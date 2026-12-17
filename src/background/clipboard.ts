/**
 * M7: clear the clipboard from the worker via an offscreen document (service workers
 * have no clipboard access). The offscreen page lives in src/entrypoints/offscreen.
 * Firefox has no offscreen API but runs the background as an event page with a DOM,
 * so there it clears the clipboard directly (clipboardWrite permission).
 */
export const OFFSCREEN_PATH = 'offscreen.html';
export const OFFSCREEN_CLEAR = 'pv-offscreen-clear-clipboard';

let creating: Promise<void> | null = null;

async function hasOffscreen(): Promise<boolean> {
  const o = chrome.offscreen as unknown as { hasDocument?: () => Promise<boolean> };
  if (typeof o.hasDocument === 'function') return o.hasDocument();
  const ctxs = await chrome.runtime.getContexts?.({ contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType] });
  return (ctxs?.length ?? 0) > 0;
}

async function ensureOffscreen(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.offscreen) return false;
  if (await hasOffscreen()) return true;
  if (!creating) {
    creating = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_PATH,
        reasons: ['CLIPBOARD' as chrome.offscreen.Reason],
        justification: 'clear copied secret',
      })
      .finally(() => {
        creating = null;
      });
  }
  await creating;
  return true;
}

/** Overwrite the clipboard from a page with a DOM (offscreen doc, Firefox event page). */
export async function clearClipboardInPage(): Promise<void> {
  try {
    await navigator.clipboard.writeText('');
    return;
  } catch {
    /* no focus / permission: fall back to execCommand */
  }
  const ta = document.createElement('textarea');
  ta.value = ' ';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } finally {
    ta.remove();
  }
}

/** Wipe the system clipboard. Best effort: failures are swallowed (nothing secret in errors). */
export async function clearClipboardViaOffscreen(): Promise<void> {
  try {
    if (typeof chrome !== 'undefined' && !chrome.offscreen && typeof document !== 'undefined') {
      return await clearClipboardInPage();
    }
    if (!(await ensureOffscreen())) return;
    await chrome.runtime.sendMessage({ [OFFSCREEN_CLEAR]: true });
  } catch {
    /* offscreen unavailable */
  }
}

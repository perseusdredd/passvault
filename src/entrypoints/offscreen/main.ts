// Offscreen document: the only job is wiping the clipboard on request from our own worker.
import { OFFSCREEN_CLEAR as CLEAR, clearClipboardInPage as clearClipboard } from '@/background/clipboard';

chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return false;
  if (typeof msg !== 'object' || msg === null || (msg as Record<string, unknown>)[CLEAR] !== true) return false;
  void clearClipboard().then(() => sendResponse({ ok: true }));
  return true;
});

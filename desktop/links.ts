/** Desktop: WebView2 refuses new windows (target=_blank, window.open), so web links go to the default browser. */

interface LinkLike { href?: string; target?: string }
interface TargetLike { closest?: (sel: string) => LinkLike | null }

/** The http(s) URL a click should open outside the app, or null to leave the click alone. */
export function externalLink(target: unknown, ownOrigin: string): string | null {
  const a = (target as TargetLike | null)?.closest?.('a[href]');
  const href = a?.href ?? '';
  if (!/^https?:\/\//i.test(href)) return null;
  let origin = '';
  try { origin = new URL(href).origin; } catch { return null; }
  return a?.target === '_blank' || origin !== ownOrigin ? href : null;
}

export function installExternalLinks(open: (url: string) => void): void {
  document.addEventListener('click', (e) => {
    const href = externalLink(e.target, location.origin);
    if (href) { e.preventDefault(); open(href); }
  }, true);
  window.open = ((url?: string | URL) => {
    const u = url === undefined ? '' : String(url);
    if (/^https?:\/\//i.test(u)) open(u);
    return null;
  }) as typeof window.open;
}

/** F5, Ctrl+R, Ctrl+Shift+R: a reload restarts the app (vault locked, unsaved edits gone). */
export function isReloadKey(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): boolean {
  if (e.key === 'F5' || e.key === 'BrowserRefresh') return true;
  return Boolean(e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'r';
}

interface ElLike { closest?: (sel: string) => unknown; isContentEditable?: boolean }

/** The WebView's own context menu (reload, back, print…) only where it helps: text fields and selected text. */
export function wantsContextMenu(target: unknown, selectedText: string): boolean {
  if (selectedText.trim() !== '') return true;
  const el = target as ElLike | null;
  return !!el && (el.isContentEditable === true || !!el.closest?.('input, textarea, [contenteditable="true"]'));
}

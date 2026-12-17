/** One-shot hint for the settings view: which section to scroll to when it opens (desktop/web). */
export const OPEN_SECTION_KEY = 'pv:open-section';

/**
 * Open Settings at a section: desktop/web flip to their settings view (the #pv-settings button),
 * the extension opens its options page with the section as hash.
 */
export function openSettings(section: string): void {
  const btn = document.getElementById('pv-settings');
  if (btn) {
    sessionStorage.setItem(OPEN_SECTION_KEY, section);
    btn.click();
    return;
  }
  const c = (globalThis as { chrome?: { tabs?: { create(o: { url: string }): unknown }; runtime?: { getURL(p: string): string } } }).chrome;
  if (c?.tabs && c.runtime) void c.tabs.create({ url: c.runtime.getURL(`/options.html#${section}`) });
}

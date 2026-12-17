import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPEN_SECTION_KEY, openSettings } from './openSettings';

// node environment: tiny stand-ins for the DOM pieces openSettings touches
function fakes(button: { click(): void } | null) {
  const store = new Map<string, string>();
  vi.stubGlobal('document', { getElementById: (id: string) => (id === 'pv-settings' ? button : null) });
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  return store;
}

describe('openSettings', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('desktop/web: flags the section and flips to the settings view', () => {
    const click = vi.fn();
    const store = fakes({ click });
    openSettings('import');
    expect(click).toHaveBeenCalledOnce();
    expect(store.get(OPEN_SECTION_KEY)).toBe('import');
  });
  it('extension: opens the options page at the section', () => {
    const store = fakes(null);
    const create = vi.fn();
    vi.stubGlobal('chrome', { tabs: { create }, runtime: { getURL: (p: string) => `chrome-extension://id${p}` } });
    openSettings('import');
    expect(create).toHaveBeenCalledWith({ url: 'chrome-extension://id/options.html#import' });
    expect(store.size).toBe(0);
  });
});

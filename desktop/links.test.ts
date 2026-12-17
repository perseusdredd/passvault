import { describe, expect, it } from 'vitest';
import { externalLink, isReloadKey, wantsContextMenu } from './links';

const at = (href: string, target = '') => ({ closest: () => ({ href, target }) });
const OWN = 'http://tauri.localhost';

describe('externalLink', () => {
  it('sends web links that would open a new window or leave the app to the browser', () => {
    expect(externalLink(at('https://github.com/', '_blank'), OWN)).toBe('https://github.com/');
    expect(externalLink(at('http://example.com/x'), OWN)).toBe('http://example.com/x');
  });
  it('leaves in-app links, non-web schemes and non-links alone', () => {
    expect(externalLink(at('http://tauri.localhost/popup.html'), OWN)).toBeNull();
    expect(externalLink(at('javascript:alert(1)', '_blank'), OWN)).toBeNull();
    expect(externalLink(at('file:///C:/Windows/system32/calc.exe', '_blank'), OWN)).toBeNull();
    expect(externalLink({ closest: () => null }, OWN)).toBeNull();
    expect(externalLink(null, OWN)).toBeNull();
  });
});

describe('isReloadKey', () => {
  it('catches the reload keys only', () => {
    for (const e of [{ key: 'F5' }, { key: 'r', ctrlKey: true }, { key: 'R', ctrlKey: true, shiftKey: true }, { key: 'BrowserRefresh' }]) expect(isReloadKey(e), JSON.stringify(e)).toBe(true);
    for (const e of [{ key: 'r' }, { key: 'R' }, { key: 'r', ctrlKey: true, altKey: true }, { key: 'l', ctrlKey: true }, { key: 'F6' }]) expect(isReloadKey(e), JSON.stringify(e)).toBe(false);
  });
});

describe('wantsContextMenu', () => {
  const el = (inField: boolean, editable = false) => ({ closest: () => (inField ? {} : null), isContentEditable: editable });
  it('keeps the menu for text fields and selections only', () => {
    expect(wantsContextMenu(el(true), '')).toBe(true);
    expect(wantsContextMenu(el(false, true), '')).toBe(true);
    expect(wantsContextMenu(el(false), 'some text')).toBe(true);
    expect(wantsContextMenu(el(false), '')).toBe(false);
    expect(wantsContextMenu(el(false), '   ')).toBe(false);
    expect(wantsContextMenu(null, '')).toBe(false);
  });
});

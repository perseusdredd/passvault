import { describe, expect, it } from 'vitest';
import { formatHotkey, normalizeHotkey } from './hotkey';

describe('hotkey', () => {
  it('normalizes valid accelerators', () => {
    expect(normalizeHotkey('Ctrl + Alt + P')).toBe('ctrl+alt+p');
    expect(normalizeHotkey('shift+CONTROL+space')).toBe('ctrl+shift+space');
    expect(normalizeHotkey('Win+F12')).toBe('super+f12');
    expect(normalizeHotkey('alt+0')).toBe('alt+0');
  });
  it('refuses what would steal typing or cannot register', () => {
    for (const bad of ['', 'p', 'shift+p', 'ctrl', 'ctrl+alt', 'ctrl+p+q', 'ctrl+f25', 'ctrl+enter', 'ctrl+ş', 'hyper+p']) {
      expect(normalizeHotkey(bad), bad).toBeNull();
    }
  });
  it('formats for display', () => {
    expect(formatHotkey('ctrl+shift+space')).toBe('Ctrl+Shift+Space');
    expect(formatHotkey('super+f12')).toBe('Win+F12');
    expect(formatHotkey('alt+p')).toBe('Alt+P');
  });
});

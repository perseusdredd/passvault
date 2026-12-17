import { describe, expect, it } from 'vitest';
import { installHintText, shouldShowInstallHint, updateText } from './installHint';

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP_MODE = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const WINDOWS_EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0';

describe('iOS install hint', () => {
  it('shows only in iOS Safari, not installed, not dismissed', () => {
    expect(shouldShowInstallHint(IPHONE_SAFARI, false, 5, false)).toBe(true);
    expect(shouldShowInstallHint(IPAD_DESKTOP_MODE, false, 5, false)).toBe(true);
    expect(shouldShowInstallHint(IPAD_DESKTOP_MODE, false, 0, false)).toBe(false); // a real Mac
    expect(shouldShowInstallHint(IPHONE_SAFARI, true, 5, false)).toBe(false);
    expect(shouldShowInstallHint(IPHONE_SAFARI, false, 5, true)).toBe(false);
    expect(shouldShowInstallHint(IPHONE_CHROME, false, 5, false)).toBe(false);
    expect(shouldShowInstallHint(WINDOWS_EDGE, false, 0, false)).toBe(false);
  });
  it('speaks Turkish to Turkish phones', () => {
    expect(installHintText('tr-TR').text).toContain('Ana Ekrana Ekle');
    expect(installHintText('en-US').text).toContain('Add to Home Screen');
    expect(updateText('tr').reload).toBe('Yenile');
    expect(updateText('en-GB').reload).toBe('Reload');
  });
});

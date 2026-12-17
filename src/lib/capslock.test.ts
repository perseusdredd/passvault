import { describe, expect, it } from 'vitest';
import { capsLockOn } from './capslock';

describe('capsLockOn', () => {
  it('reads CapsLock from the event, null when it cannot', () => {
    expect(capsLockOn({ getModifierState: (k) => k === 'CapsLock' })).toBe(true);
    expect(capsLockOn({ getModifierState: () => false })).toBe(false);
    expect(capsLockOn({ getModifierState: (k) => k === 'Shift' })).toBe(false);
    expect(capsLockOn({})).toBeNull();
  });
});

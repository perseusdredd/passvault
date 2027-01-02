import { describe, expect, it } from 'vitest';
import { deepActiveElement, parseFillMessage, planTriggeredFill, loginMenuItems, profileMenuItems, typedPassword } from './trigger';

describe('parseFillMessage', () => {
  it('accepts our own fill message', () => {
    expect(parseFillMessage({ type: 'pv:fill', via: 'menu' }, 'ext', 'ext')).toBe('menu');
    expect(parseFillMessage({ type: 'pv:fill', via: 'command' }, 'ext', 'ext')).toBe('command');
  });
  it('rejects other senders, other types and bad via', () => {
    expect(parseFillMessage({ type: 'pv:fill', via: 'menu' }, 'other', 'ext')).toBeNull();
    expect(parseFillMessage({ type: 'pv:fill', via: 'menu' }, undefined, undefined)).toBeNull();
    expect(parseFillMessage({ type: 'pv:rpc', via: 'menu' }, 'ext', 'ext')).toBeNull();
    expect(parseFillMessage({ type: 'pv:fill', via: 'x' }, 'ext', 'ext')).toBeNull();
    expect(parseFillMessage(null, 'ext', 'ext')).toBeNull();
  });
});

describe('planTriggeredFill', () => {
  it('none / fill the only match / menu for several', () => {
    expect(planTriggeredFill([])).toEqual({ kind: 'none' });
    expect(planTriggeredFill([{ id: 'a' }])).toEqual({ kind: 'fill', id: 'a' });
    expect(planTriggeredFill([{ id: 'a' }, { id: 'b' }])).toEqual({ kind: 'menu' });
  });
});

describe('deepActiveElement', () => {
  it('follows open shadow roots to the focused field', () => {
    const input = { tag: 'input' };
    const inner = { shadowRoot: { activeElement: input } };
    const host = { shadowRoot: { activeElement: inner } };
    expect(deepActiveElement({ activeElement: host })).toBe(input);
  });
  it('returns the plain active element or null', () => {
    const el = { tag: 'input', shadowRoot: null };
    expect(deepActiveElement({ activeElement: el })).toBe(el);
    expect(deepActiveElement({ activeElement: null })).toBeNull();
  });
});

describe('menu rows', () => {
  it('shows the username under same-site logins and skips trash and other types', () => {
    expect(loginMenuItems([
      { id: 'a', title: 'GitHub', type: 'login', subtitle: 'work@x.com' },
      { id: 'b', title: 'GitHub', type: 'login', subtitle: '' },
      { id: 'c', title: 'Old', type: 'login', trashed: true, subtitle: 'x' },
      { id: 'd', title: 'Card', type: 'creditCard', subtitle: '•••• 1' },
    ])).toEqual([{ id: 'a', title: 'GitHub', subtitle: 'work@x.com' }, { id: 'b', title: 'GitHub' }]);
  });
  it('labels cards by their last four digits when known', () => {
    expect(profileMenuItems([
      { id: 'v', title: 'Visa', type: 'creditCard', subtitle: '•••• 4242' },
      { id: 'm', title: 'Master', type: 'creditCard' },
      { id: 'i', title: 'Me', type: 'identity' },
    ]).map((r) => r.subtitle)).toEqual(['•••• 4242', 'Card', 'Identity']);
  });
});

describe('typedPassword', () => {
  const f = (role: string, value: string) => ({ role, value });
  it('takes the new password, also when every field looks the same', () => {
    expect(typedPassword([f('password', 'old'), f('password', 'new'), f('password', 'new')])).toBe('new');
    expect(typedPassword([f('password', 'old'), f('newPassword', 'new')])).toBe('new');
    expect(typedPassword([f('username', 'ada'), f('password', 'pw')])).toBe('pw');
    expect(typedPassword([f('username', 'ada'), f('password', '')])).toBe('');
  });
});

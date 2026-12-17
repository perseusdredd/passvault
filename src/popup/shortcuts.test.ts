import { describe, expect, it } from 'vitest';
import { escTarget, isEditKey, moveSelection, passwordFieldId, primaryCopyField, shortcutFor, usernameFieldId } from './shortcuts';

describe('shortcutFor: Shift+Enter', () => {
  it('copies the 2FA code from the list and the search box, never from a field or a focused button', () => {
    expect(shortcutFor({ key: 'Enter', shiftKey: true }, 'none')).toBe('copyTotp');
    expect(shortcutFor({ key: 'Enter', shiftKey: true }, 'search')).toBe('copyTotp');
    expect(shortcutFor({ key: 'Enter', shiftKey: true }, 'field')).toBeNull();
    expect(shortcutFor({ key: 'Enter', shiftKey: true }, 'button')).toBeNull();
    expect(shortcutFor({ key: 'Enter' }, 'none')).toBe('copy');
    expect(shortcutFor({ key: 'Enter', shiftKey: true, ctrlKey: true }, 'none')).toBe('open');
  });
});

describe('shortcutFor', () => {
  it('Ctrl/Cmd+K focuses search from anywhere, even inside a field', () => {
    expect(shortcutFor({ key: 'k', ctrlKey: true }, 'field')).toBe('search');
    expect(shortcutFor({ key: 'K', metaKey: true }, 'none')).toBe('search');
  });
  it('/ and ? only when not typing in search', () => {
    expect(shortcutFor({ key: '/' }, 'none')).toBe('search');
    expect(shortcutFor({ key: '?' }, 'button')).toBe('help');
    expect(shortcutFor({ key: '/' }, 'search')).toBeNull();
    expect(shortcutFor({ key: '?' }, 'search')).toBeNull();
  });
  it('arrows and Enter work from the search box', () => {
    expect(shortcutFor({ key: 'ArrowDown' }, 'search')).toBe('down');
    expect(shortcutFor({ key: 'ArrowUp' }, 'search')).toBe('up');
    expect(shortcutFor({ key: 'Enter' }, 'search')).toBe('copy');
    expect(shortcutFor({ key: 'Enter', ctrlKey: true }, 'search')).toBe('open');
  });
  it('leaves a focused button its native Enter, other fields untouched', () => {
    expect(shortcutFor({ key: 'Enter' }, 'button')).toBeNull();
    expect(shortcutFor({ key: 'ArrowDown' }, 'field')).toBeNull();
    expect(shortcutFor({ key: '/' }, 'field')).toBeNull();
  });
  it('ignores Alt combos and other Ctrl keys', () => {
    expect(shortcutFor({ key: 'k', ctrlKey: true, altKey: true }, 'none')).toBeNull();
    expect(shortcutFor({ key: 'c', ctrlKey: true }, 'none')).toBeNull();
    expect(shortcutFor({ key: 'a' }, 'none')).toBeNull();
  });
  it('Ctrl+L locks from anywhere on the list (the handler only runs there)', () => {
    expect(shortcutFor({ key: 'l', ctrlKey: true }, 'none')).toBe('lock');
    expect(shortcutFor({ key: 'L', metaKey: true }, 'search')).toBe('lock');
    expect(shortcutFor({ key: 'l', ctrlKey: true }, 'field')).toBe('lock');
    expect(shortcutFor({ key: 'l', ctrlKey: true, shiftKey: true }, 'none')).toBeNull();
    expect(shortcutFor({ key: 'l' }, 'none')).toBeNull();
  });
  it('Alt+Enter copies the username (list and search box only)', () => {
    expect(shortcutFor({ key: 'Enter', altKey: true }, 'none')).toBe('copyUser');
    expect(shortcutFor({ key: 'Enter', altKey: true }, 'search')).toBe('copyUser');
    expect(shortcutFor({ key: 'Enter', altKey: true }, 'field')).toBeNull();
    expect(shortcutFor({ key: 'Enter', altKey: true }, 'button')).toBeNull();
    expect(shortcutFor({ key: 'Enter', altKey: true, ctrlKey: true }, 'none')).toBeNull();
    expect(shortcutFor({ key: 'Enter', altKey: true, shiftKey: true }, 'none')).toBeNull();
    expect(shortcutFor({ key: 'x', altKey: true }, 'none')).toBeNull();
  });
});

describe('usernameFieldId', () => {
  const f = (id: string, label: string, kind: string, extra = {}) => ({ id, label, kind, value: 'v', ...extra });
  it('finds a login username by id, label or email kind, never a secret', () => {
    const login = (fields: unknown[]) => ({ type: 'login', sections: [{ id: 'm', fields }] }) as never;
    expect(usernameFieldId(login([f('password', 'Password', 'password'), f('username', 'Username', 'text')]))).toBe('username');
    expect(usernameFieldId(login([f('a', 'E-posta', 'text')]))).toBe('a');
    expect(usernameFieldId(login([f('b', 'Work mail', 'email')]))).toBe('b');
    expect(usernameFieldId(login([f('c', 'Username', 'text', { concealed: true })]))).toBeNull();
    expect(usernameFieldId(login([f('username', 'Username', 'text', { value: '' })]))).toBeNull();
    expect(usernameFieldId({ type: 'identity', sections: [{ id: 'm', fields: [f('email', 'Email', 'email')] }] } as never)).toBeNull();
  });
});

describe('moveSelection', () => {
  it('starts at the ends and clamps', () => {
    expect(moveSelection(-1, 3, 1)).toBe(0);
    expect(moveSelection(-1, 3, -1)).toBe(2);
    expect(moveSelection(2, 3, 1)).toBe(2);
    expect(moveSelection(0, 3, -1)).toBe(0);
    expect(moveSelection(1, 3, 1)).toBe(2);
    expect(moveSelection(0, 0, 1)).toBe(-1);
  });
});

describe('passwordFieldId', () => {
  it('finds the first password field across sections', () => {
    const sections = [
      { id: 's1', fields: [{ id: 'u', label: 'User', kind: 'text' as const, value: '' }] },
      { id: 's2', fields: [{ id: 'pw', label: 'Pass', kind: 'password' as const, value: '' }] },
    ];
    expect(passwordFieldId({ sections } as never)).toBe('pw');
    expect(passwordFieldId({ sections: [sections[0]!] } as never)).toBeNull();
  });
});

describe('primaryCopyField', () => {
  const f = (id: string, label: string, kind: string, extra = {}) => ({ id, label, kind, value: 'x', ...extra });
  it('copies a card number, never the CVV', () => {
    const card = { type: 'creditCard', sections: [{ id: 'main', fields: [
      f('cardholder', 'Cardholder name', 'text'), f('number', 'Card number', 'number', { concealed: true }),
      f('cvv', 'Security code', 'password', { concealed: true }), f('pin', 'PIN', 'password', { concealed: true }),
    ] }] };
    expect(primaryCopyField(card as never)).toEqual({ id: 'number', what: 'cardNumber' });
    // imported card without our ids: matched by label
    const imported = { type: 'creditCard', sections: [{ id: 's', fields: [f('a', 'CVV', 'password'), f('b', 'Number', 'text')] }] };
    expect(primaryCopyField(imported as never)).toEqual({ id: 'b', what: 'cardNumber' });
    expect(primaryCopyField({ type: 'creditCard', sections: [{ id: 's', fields: [f('cvv', 'CVV', 'password')] }] } as never)).toBeNull();
  });
  it('bank account -> IBAN, identity -> email, login -> password', () => {
    expect(primaryCopyField({ type: 'bankAccount', sections: [{ id: 'main', fields: [f('bankName', 'Bank name', 'text'), f('iban', 'IBAN', 'text'), f('pin', 'PIN', 'password')] }] } as never))
      .toEqual({ id: 'iban', what: 'iban' });
    expect(primaryCopyField({ type: 'identity', sections: [{ id: 'main', fields: [f('firstName', 'First name', 'text'), f('email', 'Email', 'email')] }] } as never))
      .toEqual({ id: 'email', what: 'email' });
    expect(primaryCopyField({ type: 'login', sections: [{ id: 'main', fields: [f('username', 'Username', 'text'), f('password', 'Password', 'password')] }] } as never))
      .toEqual({ id: 'password', what: 'password' });
    expect(primaryCopyField({ type: 'secureNote', sections: [] } as never)).toBeNull();
  });
});

describe('Home/End and Esc', () => {
  it('Home/End jump in the list, not in the search box or a field', () => {
    expect(shortcutFor({ key: 'Home' }, 'none')).toBe('first');
    expect(shortcutFor({ key: 'End' }, 'button')).toBe('last');
    expect(shortcutFor({ key: 'Home' }, 'search')).toBeNull();
    expect(shortcutFor({ key: 'End' }, 'field')).toBeNull();
  });
  it('Esc targets per screen', () => {
    expect(escTarget('detail')).toBe('from');
    expect(escTarget('history')).toBe('detail');
    for (const v of ['watchtower', 'generator', 'passkeys', 'trash', 'kit', 'inbox']) expect(escTarget(v), v).toBe('list');
    for (const v of ['list', 'edit', 'quickunlock', 'relogin']) expect(escTarget(v), v).toBeNull();
  });
});

describe('isEditKey', () => {
  it('Ctrl/Cmd+E only', () => {
    expect(isEditKey({ key: 'e', ctrlKey: true })).toBe(true);
    expect(isEditKey({ key: 'E', metaKey: true })).toBe(true);
    expect(isEditKey({ key: 'e' })).toBe(false);
    expect(isEditKey({ key: 'e', ctrlKey: true, shiftKey: true })).toBe(false);
    expect(isEditKey({ key: 'e', ctrlKey: true, altKey: true })).toBe(false);
  });
});

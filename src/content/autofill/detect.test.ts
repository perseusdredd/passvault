import { describe, expect, it } from 'vitest';
import { classifyFieldLike, classifyFormKind, type FieldLike } from './detect';

const c = (f: FieldLike) => classifyFieldLike(f);

describe('classifyFieldLike', () => {
  it('current-password token -> password', () => {
    expect(c({ type: 'text', autocomplete: 'current-password' })).toBe('password');
  });
  it('new-password token -> newPassword', () => {
    expect(c({ type: 'password', autocomplete: 'new-password' })).toBe('newPassword');
  });
  it('one-time-code token -> otp', () => {
    expect(c({ type: 'text', autocomplete: 'one-time-code' })).toBe('otp');
  });
  it('username autocomplete token (with section prefix)', () => {
    expect(c({ type: 'text', autocomplete: 'section-login username' })).toBe('username');
  });
  it('name/id/placeholder heuristics', () => {
    expect(c({ type: 'text', name: 'user_login' })).toBe('username');
    expect(c({ type: 'text', id: 'userId' })).toBe('username');
    expect(c({ type: 'text', placeholder: 'Email address' })).toBe('email');
    expect(c({ type: 'text', labelText: 'Verification code' })).toBe('otp');
    expect(c({ type: 'text', ariaLabel: 'Full name' })).toBe('name');
  });
  it('type=password and type=email', () => {
    expect(c({ type: 'password', name: 'pw' })).toBe('password');
    expect(c({ type: 'password', name: 'confirm_password' })).toBe('newPassword');
    expect(c({ type: 'email' })).toBe('email');
  });
  it('credit card fields', () => {
    expect(c({ autocomplete: 'cc-number' })).toBe('ccNumber');
    expect(c({ type: 'text', name: 'cardnumber' })).toBe('ccNumber');
    expect(c({ autocomplete: 'cc-exp' })).toBe('ccExp');
    expect(c({ autocomplete: 'cc-csc' })).toBe('ccCvv');
    expect(c({ type: 'text', name: 'cvv' })).toBe('ccCvv');
  });
  it('ignores non-text controls and unlabeled fields', () => {
    expect(c({ type: 'hidden', name: 'username' })).toBe('unknown');
    expect(c({ type: 'checkbox', name: 'remember_me' })).toBe('unknown');
    expect(c({ type: 'text' })).toBe('unknown');
  });
});

describe('identity & card roles', () => {
  it('autocomplete tokens', () => {
    expect(c({ autocomplete: 'shipping given-name' })).toBe('firstName');
    expect(c({ autocomplete: 'family-name' })).toBe('lastName');
    expect(c({ autocomplete: 'tel' })).toBe('phone');
    expect(c({ autocomplete: 'address-line2' })).toBe('address2');
    expect(c({ autocomplete: 'postal-code' })).toBe('zip');
    expect(c({ autocomplete: 'cc-exp-month' })).toBe('ccExpMonth');
    expect(c({ autocomplete: 'cc-name' })).toBe('ccName');
  });
  it('heuristics', () => {
    expect(c({ type: 'text', name: 'first_name' })).toBe('firstName');
    expect(c({ type: 'tel' })).toBe('phone');
    expect(c({ type: 'text', placeholder: 'Street address' })).toBe('address1');
    expect(c({ type: 'text', name: 'zipcode' })).toBe('zip');
    expect(c({ type: 'text', placeholder: 'Name on card' })).toBe('ccName');
    expect(c({ type: 'text', name: 'expiry_year' })).toBe('ccExpYear');
    expect(c({ type: 'text', placeholder: 'Email address' })).toBe('email');
  });
});

describe('classifyFormKind', () => {
  it('login: username + password', () => {
    expect(classifyFormKind(['username', 'password'])).toBe('login');
  });
  it('signup: new-password present', () => {
    expect(classifyFormKind(['email', 'newPassword', 'newPassword'])).toBe('signup');
  });
  it('signup: two plain password fields', () => {
    expect(classifyFormKind(['username', 'password', 'password'])).toBe('signup');
  });
  it('signup by submit text', () => {
    expect(classifyFormKind(['email', 'password'], { submitText: 'Create account' })).toBe('signup');
  });
  it('change password: current + new', () => {
    expect(classifyFormKind(['password', 'newPassword'])).toBe('changePassword');
  });
  it('otp-only and identifier-first steps', () => {
    expect(classifyFormKind(['otp'])).toBe('otp');
    expect(classifyFormKind(['email'])).toBe('login');
  });
});

describe('classifyFieldLike on <select>', () => {
  it('expiry month/year, country, state selects', () => {
    expect(c({ type: 'select-one', name: 'exp_month' })).toBe('ccExpMonth');
    expect(c({ type: 'select-one', id: 'expYear' })).toBe('ccExpYear');
    expect(c({ type: 'select-one', autocomplete: 'cc-exp-month' })).toBe('ccExpMonth');
    expect(c({ type: 'select-one', name: 'country' })).toBe('country');
    expect(c({ type: 'select-one', autocomplete: 'shipping address-level1' })).toBe('state');
  });
});

describe('a name that contradicts the input type', () => {
  it('type=tel is often only a number keypad', () => {
    expect(c({ type: 'tel', name: 'cardnumber' })).toBe('ccNumber');
    expect(c({ type: 'tel', name: 'exp' })).toBe('ccExp');
    expect(c({ type: 'tel', name: 'cvc' })).toBe('ccCvv');
    expect(c({ type: 'tel', name: 'otp' })).toBe('otp');
    expect(c({ type: 'tel', labelText: 'Phone number for your verification code' })).toBe('phone');
    expect(c({ type: 'tel', name: 'contact' })).toBe('phone');
  });
  it('type=password may hide a card code or a one-time code', () => {
    expect(c({ type: 'password', name: 'cvv' })).toBe('ccCvv');
    expect(c({ type: 'password', name: 'otp' })).toBe('otp');
    expect(c({ type: 'password', placeholder: 'Passcode' })).toBe('password');
    expect(c({ type: 'password', labelText: 'One-time password or password' })).toBe('password');
  });
  it('change forms in Turkish and other languages', () => {
    for (const s of ['Yeni şifre', 'Yeni parola', 'Yeni şifre (tekrar)', 'Parola tekrar', 'Şifrenizi tekrar girin', 'Neues Passwort', 'Nouveau mot de passe', 'Nueva contraseña']) {
      expect(c({ type: 'password', labelText: s }), s).toBe('newPassword');
    }
    expect(c({ type: 'password', labelText: 'Mevcut şifre' })).toBe('password');
    expect(c({ type: 'password', labelText: 'Şifre' })).toBe('password');
  });
});

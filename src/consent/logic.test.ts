import { describe, it, expect } from 'vitest';
import { parseRequestId, formatRequest, buildResult } from './logic';

describe('consent logic', () => {
  it('parses id', () => {
    expect(parseRequestId('?id=abc')).toBe('abc');
    expect(parseRequestId('')).toBeNull();
    expect(parseRequestId('?id=%20')).toBeNull();
  });
  it('formats request', () => {
    const v = formatRequest({ id: '1', kind: 'create', rpId: 'example.com', origin: 'https://login.example.com', accountLabel: 'alice', userVerification: 'required' });
    expect(v.needsPassword).toBe(true);
    expect(v.account).toBe('alice');
    expect(v.rpNote).toContain('login.example.com');
    const g = formatRequest({ id: '2', kind: 'get', rpId: 'a.com', origin: 'https://a.com' });
    expect(g.needsPassword).toBe(false);
    expect(g.rpNote).toBeNull();
    expect(g.account).toBeNull();
  });
  it('builds results', () => {
    expect(buildResult('1', false, 'pw')).toEqual({ id: '1', approved: false, verified: false });
    expect(buildResult('1', true, '')).toEqual({ id: '1', approved: true, verified: false });
    expect(buildResult('1', true, 'pw')).toEqual({ id: '1', approved: true, verified: true, password: 'pw' });
  });
  it('deny never carries the password', () => {
    expect('password' in buildResult('1', false, 'secret')).toBe(false);
  });
  it('empty approve has no password key; password is not trimmed', () => {
    expect('password' in buildResult('1', true, '')).toBe(false);
    expect(buildResult('1', true, ' pw ').password).toBe(' pw ');
  });
  it('result does not alias later field clearing', () => {
    let field = 'pw';
    const r = buildResult('1', true, field);
    field = '';
    expect(r.password).toBe('pw');
    expect(field).toBe('');
  });
});

import { DICT, t } from './strings';
describe('consent i18n', () => {
  it('every key has tr and en', () => {
    for (const e of Object.values(DICT)) { expect(e.tr).toBeTruthy(); expect(e.en).toBeTruthy(); }
  });
  it('localizes titles and rpNote', () => {
    const r = { id: '1', kind: 'create' as const, rpId: 'example.com', origin: 'https://login.example.com' };
    expect(formatRequest(r, 'en').title).toBe('Create a new passkey');
    expect(formatRequest(r, 'tr').title).toBe('Yeni geçiş anahtarı oluştur');
    expect(formatRequest(r, 'en').rpNote).toBe('Request comes from login.example.com');
    expect(t('approve', 'en')).toBe('Approve');
    expect(t('stepUpHint', 'tr')).toContain('ana parola');
  });
});

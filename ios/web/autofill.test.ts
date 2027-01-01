import { describe, expect, it } from 'vitest';
import type { VaultItem } from '@core/models/item';
import { newPasskeyItem, toEntry } from './autofill';

const login = (over: Partial<VaultItem> = {}): VaultItem => ({
  id: '1', type: 'login', title: 'Site', vaultId: 'v', tags: [], favorite: false, archived: false, trashed: false, createdAt: 0, updatedAt: 0,
  uris: [{ href: 'https://login.example.com/x', match: 'domain' }],
  sections: [{ id: 'main', fields: [
    { id: 'username', label: 'Username', kind: 'text', value: 'ada' },
    { id: 'password', label: 'Password', kind: 'password', value: 'pw', concealed: true },
  ] }],
  ...over,
});

describe('iOS AutoFill entries', () => {
  it('keeps the user, password, code parameters and registrable domain', () => {
    expect(toEntry(login({ totp: 'otpauth://totp/x?secret=GEZDGNBV&digits=8' }), [])).toEqual({
      id: '1', title: 'Site', user: 'ada', password: 'pw',
      otp: { key: btoa('12345'), algorithm: 'SHA1', digits: 8, period: 30 },
      sites: [{ host: 'example.com', exact: false }],
    });
  });
  it('follows the match rule and the never-fill list', () => {
    const uris: VaultItem['uris'] = [
      { href: 'https://a.example.com', match: 'host' }, { href: 'https://github.io', match: 'domain' },
      { href: 'https://off.com', match: 'never' }, { href: 'https://blocked.com', match: 'domain' },
    ];
    expect(toEntry(login({ uris }), ['blocked.com'])?.sites).toEqual([{ host: 'a.example.com', exact: true }, { host: 'github.io', exact: true }]);
  });
  it('leaves out trashed, archived, other types and empty logins', () => {
    for (const o of [{ trashed: true }, { archived: true }, { type: 'secureNote' as const }, { sections: [] }]) expect(toEntry(login(o), [])).toBeNull();
  });
  it('hands over passkeys, and a new one from the extension keeps its bytes', () => {
    const passkey = { rpId: 'example.com', credentialId: '+/8=', userHandle: 'AQ==', privateKey: 'AQID' };
    const item = newPasskeyItem({ passkey, publicKey: '+/8=', userName: 'ada', createdAt: 5 }, 'v');
    expect(item.passkey).toMatchObject({ credentialId: '-_8', userHandle: 'AQ', publicKey: '-_8', signCount: 0 });
    expect(toEntry(item, [])).toEqual({ id: item.id, title: 'example.com — ada', user: 'ada', sites: [], passkey });
    expect(toEntry({ ...item, trashed: true }, [])).toBeNull();
    expect(toEntry({ ...item, passkey: { ...item.passkey!, privateKey: '!!' } }, [])).toBeNull();
  });
  it('a broken or Steam code does not drop the password', () => {
    for (const totp of ['otpauth://totp/x?secret=!!', 'otpauth://totp/Steam:x?secret=GEZDGNBV']) {
      const e = toEntry(login({ totp }), []);
      expect(e?.password).toBe('pw');
      expect(e?.otp).toBeUndefined();
    }
  });
});

import { describe, expect, it } from 'vitest';
import type { VaultItem } from '@core/models/item';
import { contentKey } from './dedupe';

const base = (): VaultItem => ({
  id: 'a', type: 'login', title: 'GitHub', vaultId: 'v', tags: [], favorite: false, archived: false, trashed: false, createdAt: 1, updatedAt: 2,
  uris: [{ href: 'https://github.com/', match: 'domain' }],
  sections: [{ id: 's', fields: [{ id: 'u', label: 'username', kind: 'text', value: 'duru' }, { id: 'p', label: 'password', kind: 'password', value: 'pw' }] }],
});

describe('import de-duplication key', () => {
  it('ignores ids, timestamps, tags, field order, label case and trailing slashes', () => {
    const b = { ...base(), id: 'b', createdAt: 9, updatedAt: 9, tags: ['x'], title: ' github ', uris: [{ href: 'https://GitHub.com', match: 'host' as const }] };
    b.sections = [{ id: 'z', fields: [...base().sections[0]!.fields].reverse().map((f) => ({ ...f, label: f.label.toUpperCase() })) }];
    expect(contentKey(b)).toBe(contentKey(base()));
  });
  it('an item imported when the 2FA secret was stored twice is the same item', () => {
    const now = { ...base(), totp: 'GEZDGNBV' };
    const then = { ...base(), totp: 'GEZDGNBV' };
    then.sections[0]!.fields.push({ id: 'o', label: 'one-time password', kind: 'otp', value: 'GEZDGNBV' });
    expect(contentKey(then)).toBe(contentKey(now));
    then.sections[0]!.fields[2]!.value = 'ANOTHER';
    expect(contentKey(then)).not.toBe(contentKey(now));
  });
  it('differs when any value, the type, notes or TOTP differ', () => {
    const k = contentKey(base());
    const pw = base(); pw.sections[0]!.fields[1]!.value = 'other';
    expect(contentKey(pw)).not.toBe(k);
    expect(contentKey({ ...base(), type: 'password' })).not.toBe(k);
    expect(contentKey({ ...base(), notes: 'n' })).not.toBe(k);
    expect(contentKey({ ...base(), totp: 'otpauth://totp/x?secret=ABC' })).not.toBe(k);
  });
});

it('keeps two passkeys or documents that differ only in the key or the file', () => {
  const passkey = (credentialId: string) => ({ ...base(), type: 'passkey' as const, passkey: { credentialId, rpId: 'a.com', userHandle: '', userName: 'me', privateKey: '', publicKey: '', signCount: 0, createdAt: 1 } });
  expect(contentKey(passkey('a'))).not.toBe(contentKey(passkey('b')));
  const file = (dataB64: string) => ({ ...base(), attachments: [{ id: 'x', name: 'a.pdf', mime: '', size: 1, dataB64 }] });
  expect(contentKey(file('AA=='))).not.toBe(contentKey(file('AQ==')));
});

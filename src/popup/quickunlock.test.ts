import { describe, expect, it } from 'vitest';
import {
  b64decode, b64encode, deriveKey, enrollFlow, openMasterPassword, randomPrfSaltB64,
  sealMasterPassword, unlockFlow, QuickUnlockError,
} from './quickunlock';
import type { QuickUnlockAuthn } from './quickunlock';
import { quickUnlockErrorKey } from './quickunlock';
import { strings } from './strings';

const prf = (n: number) => new Uint8Array(32).fill(n);
const salt = () => b64encode(new Uint8Array(32).fill(7));

describe('quickunlock crypto', () => {
  it('b64 round-trips', () => {
    const b = new Uint8Array([0, 1, 2, 250, 255]);
    expect(Array.from(b64decode(b64encode(b)))).toEqual(Array.from(b));
  });
  it('random salt is 32 bytes and varies', () => {
    const a = randomPrfSaltB64();
    expect(b64decode(a).length).toBe(32);
    expect(a).not.toBe(randomPrfSaltB64());
  });
  it('deriveKey is deterministic for same prf+salt', async () => {
    const s = salt();
    const k1 = await deriveKey(prf(1), s);
    const k2 = await deriveKey(prf(1), s);
    const sealed = await sealMasterPassword(k1, 'hunter2');
    expect(await openMasterPassword(k2, sealed)).toBe('hunter2');
  });
  it('seal/open round-trip incl. unicode, fresh iv each time', async () => {
    const k = await deriveKey(prf(2), salt());
    const a = await sealMasterPassword(k, 'şifre-🔒');
    const b = await sealMasterPassword(k, 'şifre-🔒');
    expect(a.iv).not.toBe(b.iv);
    expect(await openMasterPassword(k, a)).toBe('şifre-🔒');
  });
  it('wrong prf, wrong salt, or tampered data fails', async () => {
    const s = salt();
    const sealed = await sealMasterPassword(await deriveKey(prf(1), s), 'pw');
    await expect(openMasterPassword(await deriveKey(prf(2), s), sealed)).rejects.toBeTruthy();
    await expect(openMasterPassword(await deriveKey(prf(1), randomPrfSaltB64()), sealed)).rejects.toBeTruthy();
    const ct = b64decode(sealed.ct); ct[0] = (ct[0] ?? 0) ^ 1;
    await expect(openMasterPassword(await deriveKey(prf(1), s), { ...sealed, ct: b64encode(ct) })).rejects.toBeTruthy();
  });
});

describe('quickUnlockErrorKey', () => {
  it('maps codes to existing localized keys', () => {
    expect(quickUnlockErrorKey(new QuickUnlockError('prf-unsupported'))).toBe('qu.prfUnsupported');
    expect(quickUnlockErrorKey(new QuickUnlockError('cancelled'))).toBe('qu.cancelled');
    expect(quickUnlockErrorKey(new Error('x'))).toBe('qu.failed');
    for (const k of ['qu.prfUnsupported', 'qu.unsupported', 'qu.cancelled', 'qu.failed'] as const) {
      expect(strings[k].tr.length).toBeGreaterThan(0);
      expect(strings[k].en.length).toBeGreaterThan(0);
    }
  });
});

describe('quickunlock flows (injected authn)', () => {
  const fake: QuickUnlockAuthn = {
    enrollCredential: async () => ({ credentialId: 'Y3JlZA==' }),
    getPrfOutput: async (id, saltB64) => {
      expect(id).toBe('Y3JlZA==');
      return prf(b64decode(saltB64)[0] ?? 0); // deterministic per salt
    },
  };
  it('enroll then unlock returns the master password', async () => {
    const saved = await enrollFlow(fake, 'me', 'correct horse');
    expect(saved.credentialId).toBe('Y3JlZA==');
    expect(JSON.stringify(saved)).not.toContain('correct horse');
    expect(await unlockFlow(fake, saved)).toBe('correct horse');
  });
  it('unlock returns null when nothing enrolled', async () => {
    expect(await unlockFlow(fake, { credentialId: null, prfSalt: null, sealed: null })).toBeNull();
  });
  it('unlock propagates authn errors', async () => {
    const saved = await enrollFlow(fake, 'me', 'pw');
    const bad: QuickUnlockAuthn = { ...fake, getPrfOutput: async () => { throw new QuickUnlockError('cancelled'); } };
    await expect(unlockFlow(bad, saved)).rejects.toMatchObject({ code: 'cancelled' });
  });
});

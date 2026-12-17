import { describe, expect, it } from 'vitest';
import { b64decode, b64encode } from './b64';
import { assertKdfBounds, cryptoEngine as e, pbkdf2Sha256 } from './engine';
import type { KdfParams } from '@core/crypto/types';

const te = new TextEncoder();
const td = new TextDecoder();
const hex = (u: Uint8Array) => Array.from(u, (x) => x.toString(16).padStart(2, '0')).join('');

const fastArgon = (): KdfParams => ({ ...e.newKdfParams(), memoryKiB: 256, iterations: 1 });

describe('b64', () => {
  it('round-trips without padding', () => {
    for (const n of [0, 1, 2, 3, 16, 100]) {
      const b = e.randomBytes(n);
      const s = b64encode(b);
      expect(s).not.toMatch(/[=+/]/);
      expect(b64decode(s)).toEqual(b);
    }
  });
});

describe('seal/open', () => {
  it('round-trips and rejects wrong key', async () => {
    const k = await e.generateItemKey();
    const s = await e.seal(k, te.encode('hunter2'));
    expect(s.v).toBe(1);
    expect(b64decode(s.iv).length).toBe(12);
    expect(td.decode(await e.open(k, s))).toBe('hunter2');
    await expect(e.open(await e.generateItemKey(), s)).rejects.toThrow();
  });

  it('binds AAD', async () => {
    const k = await e.generateItemKey();
    const s = await e.seal(k, te.encode('x'), te.encode('item-1'));
    expect(td.decode(await e.open(k, s, te.encode('item-1')))).toBe('x');
    await expect(e.open(k, s, te.encode('item-2'))).rejects.toThrow();
    await expect(e.open(k, s)).rejects.toThrow();
  });
});

describe('key wrap', () => {
  it('wrap/unwrap yields a working key', async () => {
    const wk = await e.generateItemKey();
    const item = await e.generateItemKey();
    const sealed = await e.seal(item, te.encode('secret'));
    const wrapped = await e.wrapKey(wk, item);
    const unwrapped = await e.unwrapKey(wk, wrapped);
    expect(td.decode(await e.open(unwrapped, sealed))).toBe('secret');
    await expect(e.unwrapKey(await e.generateItemKey(), wrapped)).rejects.toThrow();
  });
});

describe('deriveAccountKey', () => {
  for (const algo of ['argon2id', 'pbkdf2'] as const) {
    it(`is deterministic and depends on both secrets (${algo})`, async () => {
      const kdf: KdfParams =
        algo === 'argon2id'
          ? fastArgon()
          : { algo, salt: e.newKdfParams().salt, iterations: 1000, keyLen: 32 };
      const sk = e.generateSecretKey();
      const k1 = await e.deriveAccountKey('correct horse', sk, kdf);
      const k2 = await e.deriveAccountKey('correct horse', sk, kdf);
      const s = await e.seal(k1, te.encode('data'));
      expect(td.decode(await e.open(k2, s))).toBe('data');
      const otherSk = await e.deriveAccountKey('correct horse', e.generateSecretKey(), kdf);
      await expect(e.open(otherSk, s)).rejects.toThrow();
      const otherPw = await e.deriveAccountKey('wrong', sk, kdf);
      await expect(e.open(otherPw, s)).rejects.toThrow();
      expect(k1.extractable).toBe(false);
    });
  }
});

describe('PBKDF2-HMAC-SHA256 known answers (RFC 7914 style vectors)', () => {
  it('c=1', async () => {
    const out = await pbkdf2Sha256(te.encode('password'), te.encode('salt'), 1, 32);
    expect(hex(out)).toBe('120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b');
  });
  it('c=2', async () => {
    const out = await pbkdf2Sha256(te.encode('password'), te.encode('salt'), 2, 32);
    expect(hex(out)).toBe('ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43');
  });
  it('c=4096', async () => {
    const out = await pbkdf2Sha256(te.encode('password'), te.encode('salt'), 4096, 32);
    expect(hex(out)).toBe('c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a');
  });
});

describe('misc', () => {
  it('secret key, kdf params, zero', () => {
    expect(b64decode(e.generateSecretKey()).length).toBeGreaterThanOrEqual(16);
    const p = e.newKdfParams();
    expect(p).toMatchObject({ algo: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1, keyLen: 32 });
    expect(b64decode(p.salt).length).toBe(16);
    const b = e.randomBytes(8);
    e.zero(b);
    expect(Array.from(b)).toEqual(new Array(8).fill(0));
  });
});

describe('hybrid public-key sharing', () => {
  it('round-trips seal to public / open with private', async () => {
    const kp = await e.generateAccountKeyPair();
    const env = await e.hybridSealTo(kp.publicKeyB64, te.encode('secret-share'));
    expect(td.decode(await e.hybridOpen(kp.privateKeyPkcs8B64, env))).toBe('secret-share');
  });

  it('rejects the wrong private key', async () => {
    const a = await e.generateAccountKeyPair();
    const b = await e.generateAccountKeyPair();
    const env = await e.hybridSealTo(a.publicKeyB64, te.encode('x'));
    await expect(e.hybridOpen(b.privateKeyPkcs8B64, env)).rejects.toThrow();
  });

  it('handles a large payload (hybrid wrap)', async () => {
    const kp = await e.generateAccountKeyPair();
    const big = new Uint8Array(20000);
    for (let i = 0; i < big.length; i += 65536) crypto.getRandomValues(big.subarray(i, i + 65536));
    const out = await e.hybridOpen(kp.privateKeyPkcs8B64, await e.hybridSealTo(kp.publicKeyB64, big));
    expect(out).toEqual(big);
  });

  it('publicKeyMatchesPrivate: true for a pair, false for mismatch/garbage', async () => {
    const a = await e.generateAccountKeyPair();
    const b = await e.generateAccountKeyPair();
    expect(await e.publicKeyMatchesPrivate(a.publicKeyB64, a.privateKeyPkcs8B64)).toBe(true);
    expect(await e.publicKeyMatchesPrivate(b.publicKeyB64, a.privateKeyPkcs8B64)).toBe(false);
    expect(await e.publicKeyMatchesPrivate('AAAA', a.privateKeyPkcs8B64)).toBe(false);
    expect(await e.publicKeyMatchesPrivate(a.publicKeyB64, 'not-a-key')).toBe(false);
  });

  it('fails when ciphertext is tampered', async () => {
    const kp = await e.generateAccountKeyPair();
    const env = await e.hybridSealTo(kp.publicKeyB64, te.encode('payload'));
    const o = JSON.parse(td.decode(b64decode(env))) as { ek: string; iv: string; ct: string };
    const ct = b64decode(o.ct);
    ct[0] = (ct[0] ?? 0) ^ 1;
    o.ct = b64encode(ct);
    const bad = b64encode(te.encode(JSON.stringify(o)));
    await expect(e.hybridOpen(kp.privateKeyPkcs8B64, bad)).rejects.toThrow();
  });
});

describe('KDF parameter bounds (server-supplied params)', () => {
  const salt = e.newKdfParams().salt;
  it('accepts the defaults and the fast test params', () => {
    expect(() => assertKdfBounds(e.newKdfParams())).not.toThrow();
    expect(() => assertKdfBounds({ algo: 'pbkdf2', salt, iterations: 1000, keyLen: 32 })).not.toThrow();
  });
  it('refuses params that would hang or exhaust the device, before deriving anything', async () => {
    const bad: KdfParams[] = [
      { ...e.newKdfParams(), memoryKiB: 64 * 1024 * 1024 },
      { ...e.newKdfParams(), iterations: 1000 },
      { ...e.newKdfParams(), parallelism: 64 },
      { ...e.newKdfParams(), keyLen: 4096 },
      { algo: 'pbkdf2', salt, iterations: 1e9, keyLen: 32 },
      { algo: 'scrypt' as 'pbkdf2', salt, iterations: 1, keyLen: 32 },
    ];
    for (const k of bad) expect(() => assertKdfBounds(k)).toThrow('kdf parameters out of range');
    await expect(e.deriveAuthKey('pw', e.generateSecretKey(), bad[0]!)).rejects.toThrow('kdf parameters out of range');
  });
});

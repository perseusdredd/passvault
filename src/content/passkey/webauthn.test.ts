import { describe, it, expect } from 'vitest';
import { toB64url, fromB64url } from './b64url';
import { cborEncode, cborDecode } from './cbor';
import {
  buildClientDataJSON, createCredential, getAssertion, derToRaw, rawToDer, concat,
  FLAG_UP, FLAG_UV, FLAG_AT, resolveRpId, isDeclined, PasskeyError, isPublicSuffix,
} from './webauthn';
import type { CreationOptionsJSON, RequestOptionsJSON } from './messages';

const origin = 'https://example.com';
const challenge = toB64url(crypto.getRandomValues(new Uint8Array(32)));

const creation: CreationOptionsJSON = {
  rp: { id: 'example.com', name: 'Example' },
  user: { id: toB64url(new Uint8Array([1, 2, 3, 4])), name: 'alice', displayName: 'Alice' },
  challenge,
  pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
};

describe('base64url', () => {
  it('round-trips all byte values', () => {
    const b = Uint8Array.from({ length: 256 }, (_, i) => i);
    const s = toB64url(b);
    expect(s).not.toMatch(/[+/=]/);
    expect(Array.from(fromB64url(s))).toEqual(Array.from(b));
  });
  it('round-trips empty and ArrayBuffer input', () => {
    expect(toB64url(new Uint8Array(0))).toBe('');
    expect(fromB64url('').length).toBe(0);
    expect(toB64url(new Uint8Array([251, 255]).buffer)).toBe('-_8');
  });
});

describe('cbor', () => {
  it('round-trips ints, strings, bytes, maps, arrays', () => {
    const v = new Map<any, any>([
      [1, 2], [3, -7], [-1, 1], [-2, new Uint8Array([9, 8, 7])], ['k', ['a', 300, 70000, true, false, null]],
    ]);
    const out = cborDecode(cborEncode(v)) as Map<any, any>;
    expect(out.get(1)).toBe(2);
    expect(out.get(3)).toBe(-7);
    expect(Array.from(out.get(-2))).toEqual([9, 8, 7]);
    expect(out.get('k')).toEqual(['a', 300, 70000, true, false, null]);
  });
  it('encodes known vectors', () => {
    expect(Array.from(cborEncode(0))).toEqual([0x00]);
    expect(Array.from(cborEncode(-7))).toEqual([0x26]);
    expect(Array.from(cborEncode(24))).toEqual([0x18, 24]);
    expect(Array.from(cborEncode('fmt'))).toEqual([0x63, 0x66, 0x6d, 0x74]);
    expect(Array.from(cborEncode({}))).toEqual([0xa0]);
  });
});

describe('clientDataJSON', () => {
  it('has the expected fields', () => {
    const j = JSON.parse(new TextDecoder().decode(buildClientDataJSON('webauthn.get', challenge, origin)));
    expect(j).toEqual({ type: 'webauthn.get', challenge, origin, crossOrigin: false });
    const c = JSON.parse(new TextDecoder().decode(buildClientDataJSON('webauthn.create', new Uint8Array([1, 2]), origin, true)));
    expect(c.type).toBe('webauthn.create');
    expect(c.challenge).toBe(toB64url(new Uint8Array([1, 2])));
    expect(c.crossOrigin).toBe(true);
  });
});

describe('DER helpers', () => {
  it('round-trips raw <-> DER including high-bit and leading-zero values', () => {
    const raw = new Uint8Array(64);
    raw.fill(0xff, 0, 32);
    raw[32] = 0; raw[33] = 0; raw.fill(0x11, 34, 64);
    expect(Array.from(derToRaw(rawToDer(raw)))).toEqual(Array.from(raw));
  });
});

describe('create -> get cycle', () => {
  it('builds a correct attestation and authenticatorData layout', async () => {
    const r = await createCredential(creation, origin);
    expect(r.credential.type).toBe('public-key');
    expect(r.credential.id).toBe(r.credential.rawId);
    expect(r.record.rpId).toBe('example.com');
    expect(r.record.signCount).toBe(0);

    const att = cborDecode(fromB64url(r.credential.response.attestationObject)) as Map<any, any>;
    expect(att.get('fmt')).toBe('none');
    expect((att.get('attStmt') as Map<any, any>).size).toBe(0);
    const ad = att.get('authData') as Uint8Array;

    const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('example.com')));
    expect(ad.slice(0, 32).length).toBe(32);
    expect(Array.from(ad.slice(0, 32))).toEqual(Array.from(rpHash));
    expect(ad[32]).toBe(FLAG_UP | FLAG_AT);
    expect(Array.from(ad.slice(33, 37))).toEqual([0, 0, 0, 0]);
    expect(Array.from(ad.slice(37, 53))).toEqual(new Array(16).fill(0));
    const idLen = ((ad[53] ?? 0) << 8) | (ad[54] ?? 0);
    expect(idLen).toBe(32);
    const credId = ad.slice(55, 55 + idLen);
    expect(toB64url(credId)).toBe(r.credential.id);
    const cose = cborDecode(ad.slice(55 + idLen)) as Map<any, any>;
    expect(cose.get(1)).toBe(2);
    expect(cose.get(3)).toBe(-7);
    expect(cose.get(-1)).toBe(1);
    expect((cose.get(-2) as Uint8Array).length).toBe(32);
    expect((cose.get(-3) as Uint8Array).length).toBe(32);
  });

  it('produces an assertion whose signature verifies against the public key', async () => {
    const created = await createCredential(creation, origin);
    const reqOpts: RequestOptionsJSON = { challenge: toB64url(crypto.getRandomValues(new Uint8Array(32))), rpId: 'example.com' };
    const record = {
      credentialId: created.record.credentialId, rpId: created.record.rpId,
      userHandle: created.record.userHandle, signCount: 41, privateKeyPkcs8: created.privateKeyPkcs8,
    };
    const { assertion, signCount } = await getAssertion(reqOpts, origin, record);
    expect(signCount).toBe(0);
    expect(assertion.response.userHandle).toBe(creation.user.id);

    const ad = fromB64url(assertion.response.authenticatorData);
    expect(ad.length).toBe(37);
    expect(ad[32]).toBe(FLAG_UP);
    expect(Array.from(ad.slice(33, 37))).toEqual([0, 0, 0, 0]); // signCount always 0 (M3)

    const cdj = fromB64url(assertion.response.clientDataJSON);
    const cd = JSON.parse(new TextDecoder().decode(cdj));
    expect(cd.type).toBe('webauthn.get');
    expect(cd.challenge).toBe(reqOpts.challenge);
    expect(cd.origin).toBe(origin);

    const pub = await crypto.subtle.importKey(
      'spki', fromB64url(created.record.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
    );
    const signed = concat(ad, new Uint8Array(await crypto.subtle.digest('SHA-256', cdj)));
    const sig = derToRaw(fromB64url(assertion.response.signature));
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, sig, signed)).toBe(true);

    // tampered data must fail
    const bad = signed.slice(); bad[0] = (bad[0] ?? 0) ^ 1;
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, sig, bad)).toBe(false);
  });

  it('rejects rpId mismatch and missing ES256', async () => {
    const c = await createCredential(creation, origin);
    const rec = { ...c.record, privateKeyPkcs8: c.privateKeyPkcs8 };
    await expect(getAssertion({ challenge, rpId: 'evil.com' }, origin, rec)).rejects.toThrow();
    await expect(createCredential({ ...creation, pubKeyCredParams: [{ type: 'public-key', alg: -257 }] }, origin)).rejects.toThrow();
  });
});

describe('rpId validation (M2)', () => {
  it('accepts exact host and parent registrable domain', () => {
    expect(resolveRpId('example.com', 'https://example.com')).toBe('example.com');
    expect(resolveRpId('example.com', 'https://login.example.com')).toBe('example.com');
    expect(resolveRpId(undefined, 'https://login.example.com')).toBe('login.example.com');
  });
  it('rejects unrelated hosts, sibling subdomains and look-alikes', () => {
    expect(() => resolveRpId('example.com', 'https://evil.com')).toThrow();
    expect(() => resolveRpId('login.example.com', 'https://example.com')).toThrow();
    expect(() => resolveRpId('example.com', 'https://notexample.com')).toThrow();
  });
  it('rejects bare public suffixes', () => {
    expect(() => resolveRpId('com', 'https://example.com')).toThrow();
    expect(() => resolveRpId('co.uk', 'https://a.co.uk')).toThrow();
    expect(() => resolveRpId('github.io', 'https://alice.github.io')).toThrow();
    expect(() => resolveRpId('vercel.app', 'https://x.vercel.app')).toThrow();
  });
  it('uses the full public suffix list, private suffixes included', () => {
    // these were missing from the old hand-written subset
    expect(() => resolveRpId('s3.amazonaws.com', 'https://bucket.s3.amazonaws.com')).toThrow();
    expect(() => resolveRpId('ngrok.io', 'https://x.ngrok.io')).toThrow();
    expect(() => resolveRpId('com.br', 'https://loja.com.br')).toThrow();
    expect(() => resolveRpId('co.in', 'https://shop.co.in')).toThrow();
    expect(() => resolveRpId('appspot.com', 'https://x.appspot.com')).toThrow();
    expect(isPublicSuffix('com.tr')).toBe(true);
    expect(isPublicSuffix('example.com.tr')).toBe(false);
    // a registrable domain under those suffixes is still fine
    expect(resolveRpId('loja.com.br', 'https://www.loja.com.br')).toBe('loja.com.br');
    expect(resolveRpId('alice.github.io', 'https://alice.github.io')).toBe('alice.github.io');
    expect(resolveRpId('app.example.co.uk', 'https://login.app.example.co.uk')).toBe('app.example.co.uk');
  });
  it('IP hosts and localhost only allow their exact host', () => {
    expect(resolveRpId('localhost', 'http://localhost:8080')).toBe('localhost');
    expect(resolveRpId('192.168.1.5', 'http://192.168.1.5')).toBe('192.168.1.5');
    expect(() => resolveRpId('168.1.5', 'http://192.168.1.5')).toThrow();
    expect(() => resolveRpId('1.5', 'http://192.168.1.5')).toThrow();
  });
  it('signals decline on violation in create and get', async () => {
    const e1 = await createCredential({ ...creation, rp: { id: 'bank.com', name: 'x' } }, 'https://evil.com').catch((e) => e);
    expect(isDeclined(e1)).toBe(true);
    const e2 = await createCredential({ ...creation, rp: { id: 'com', name: 'x' } }, origin).catch((e) => e);
    expect(isDeclined(e2)).toBe(true);
    const c = await createCredential(creation, origin);
    const rec = { ...c.record, privateKeyPkcs8: c.privateKeyPkcs8 };
    const e3 = await getAssertion({ challenge, rpId: 'bank.com' }, 'https://evil.com', rec).catch((e) => e);
    expect(isDeclined(e3)).toBe(true);
  });
  it('allows a subdomain origin to use the parent rpId end to end', async () => {
    const c = await createCredential(creation, 'https://login.example.com');
    expect(c.record.rpId).toBe('example.com');
    const rec = { ...c.record, privateKeyPkcs8: c.privateKeyPkcs8 };
    const { assertion } = await getAssertion({ challenge, rpId: 'example.com' }, 'https://www.example.com', rec);
    expect(assertion.id).toBe(c.record.credentialId);
  });
});

describe('edge cases (L7, L8)', () => {
  it('unsupported algorithm yields the decline signal, not a hard error', async () => {
    const e = await createCredential({ ...creation, pubKeyCredParams: [{ type: 'public-key', alg: -257 }] }, origin).catch((x) => x);
    expect(isDeclined(e)).toBe(true);
    expect((e as Error).message).toBe('declined');
  });
  it('opaque origin declines', async () => {
    const e = await createCredential(creation, 'null').catch((x) => x);
    expect(isDeclined(e)).toBe(true);
  });
  it('honors excludeCredentials with InvalidStateError', async () => {
    const dup = toB64url(new Uint8Array([7, 7, 7]));
    const e = await createCredential(
      { ...creation, excludeCredentials: [{ type: 'public-key', id: dup }] }, origin,
      { existingCredentialIds: [dup] },
    ).catch((x) => x);
    expect(e).toBeInstanceOf(PasskeyError);
    expect((e as Error).message).toMatch(/^InvalidStateError/);
    const ok = await createCredential(
      { ...creation, excludeCredentials: [{ type: 'public-key', id: dup }] }, origin,
      { existingCredentialIds: ['other'] },
    );
    expect(ok.credential.type).toBe('public-key');
  });
  it('sets crossOrigin and topOrigin in clientDataJSON', async () => {
    const c = await createCredential(creation, origin, { frame: { crossOrigin: true, topOrigin: 'https://top.test' } });
    const cd = JSON.parse(new TextDecoder().decode(fromB64url(c.credential.response.clientDataJSON)));
    expect(cd.crossOrigin).toBe(true);
    expect(cd.topOrigin).toBe('https://top.test');
    const same = JSON.parse(new TextDecoder().decode(buildClientDataJSON('webauthn.get', challenge, origin, false, 'https://top.test')));
    expect(same.topOrigin).toBeUndefined();
  });
});

describe('UV flag (H2)', () => {
  it('sets UV only when opts.uv === true', async () => {
    const flags = async (uv?: boolean) => {
      const c = await createCredential(creation, origin, uv === undefined ? {} : { uv });
      const ad = fromB64url(c.credential.response.authenticatorData!);
      const rec = { ...c.record, privateKeyPkcs8: c.privateKeyPkcs8 };
      const reqOpts: RequestOptionsJSON = { challenge, rpId: 'example.com' };
      const a = await getAssertion(reqOpts, origin, rec, uv === undefined ? {} : { uv });
      return [ad[32]!, fromB64url(a.assertion.response.authenticatorData)[32]!];
    };
    expect(await flags(true)).toEqual([FLAG_UP | FLAG_UV | FLAG_AT, FLAG_UP | FLAG_UV]);
    expect(await flags(false)).toEqual([FLAG_UP | FLAG_AT, FLAG_UP]);
    expect(await flags()).toEqual([FLAG_UP | FLAG_AT, FLAG_UP]);
  });
});

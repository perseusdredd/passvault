import { b64decode, b64encode } from './b64';
import type { B64 } from '@core/crypto/types';

const enc = new TextEncoder();
const dec = new TextDecoder();
const bs = (u: Uint8Array): BufferSource => u as unknown as BufferSource;
const RSA = { name: 'RSA-OAEP', hash: 'SHA-256' } as const;

export async function generateAccountKeyPair(): Promise<{
  publicKeyB64: B64;
  privateKeyPkcs8B64: B64;
}> {
  const kp = await crypto.subtle.generateKey(
    { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['encrypt', 'decrypt'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));
  try {
    return { publicKeyB64: b64encode(spki), privateKeyPkcs8B64: b64encode(pkcs8) };
  } finally {
    pkcs8.fill(0);
  }
}

/**
 * True iff the SPKI public key is the public half of the PKCS8 private key (compares RSA n/e).
 * Never throws: any malformed input yields false.
 */
export async function publicKeyMatchesPrivate(publicKeyB64: B64, privateKeyPkcs8B64: B64): Promise<boolean> {
  let pk: Uint8Array | undefined;
  try {
    pk = b64decode(privateKeyPkcs8B64);
    const priv = await crypto.subtle.importKey('pkcs8', bs(pk), RSA, true, ['decrypt']);
    const pub = await crypto.subtle.importKey('spki', bs(b64decode(publicKeyB64)), RSA, true, ['encrypt']);
    const pj = await crypto.subtle.exportKey('jwk', priv);
    const uj = await crypto.subtle.exportKey('jwk', pub);
    return !!pj.n && !!pj.e && pj.n === uj.n && pj.e === uj.e;
  } catch {
    return false;
  } finally {
    pk?.fill(0);
  }
}

export async function hybridSealTo(recipientPublicKeyB64: B64, plaintext: Uint8Array): Promise<B64> {
  const pub = await crypto.subtle.importKey('spki', bs(b64decode(recipientPublicKeyB64)), RSA, false, [
    'encrypt',
  ]);
  const aesKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', aesKey));
  try {
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const ct = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bs(iv), tagLength: 128 }, aesKey, bs(plaintext)),
    );
    const ek = new Uint8Array(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pub, bs(raw)));
    return b64encode(enc.encode(JSON.stringify({ ek: b64encode(ek), iv: b64encode(iv), ct: b64encode(ct) })));
  } finally {
    raw.fill(0);
  }
}

export async function hybridOpen(privateKeyPkcs8B64: B64, envelopeB64: B64): Promise<Uint8Array> {
  const pk = b64decode(privateKeyPkcs8B64);
  let raw: Uint8Array | undefined;
  try {
    const priv = await crypto.subtle.importKey('pkcs8', bs(pk), RSA, false, ['decrypt']);
    const env = JSON.parse(dec.decode(b64decode(envelopeB64))) as { ek?: unknown; iv?: unknown; ct?: unknown };
    if (typeof env.ek !== 'string' || typeof env.iv !== 'string' || typeof env.ct !== 'string') {
      throw new Error('malformed envelope');
    }
    raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, priv, bs(b64decode(env.ek))));
    const aes = await crypto.subtle.importKey('raw', bs(raw), { name: 'AES-GCM', length: 256 }, false, [
      'decrypt',
    ]);
    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: bs(b64decode(env.iv)), tagLength: 128 },
        aes,
        bs(b64decode(env.ct)),
      ),
    );
  } finally {
    pk.fill(0);
    raw?.fill(0);
  }
}

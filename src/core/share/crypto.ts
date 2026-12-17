/**
 * One-time share link crypto. The item payload is encrypted client-side with a fresh
 * random 256-bit AES-GCM key; the server only ever stores the envelope. The key travels
 * ONLY in the URL fragment. Envelope = base64url(JSON {v:1, iv, ct}), ct = ciphertext||tag.
 * The viewer (server/share-viewer.ts) mirrors decryptShare exactly.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

export interface ShareEnvelope {
  v: 1;
  iv: string;
  ct: string;
}

export function b64u(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64u(s: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('bad base64url');
  let p = s.replace(/-/g, '+').replace(/_/g, '/');
  while (p.length % 4) p += '=';
  const bin = atob(p);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** WebCrypto is async, so this returns a Promise (a sync signature is not possible in a service worker). */
export async function encryptShare(payload: object): Promise<{ envelope: string; keyB64: string }> {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const plain = enc.encode(JSON.stringify(payload));
  try {
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
    const env: ShareEnvelope = { v: 1, iv: b64u(iv), ct: b64u(ct) };
    return { envelope: b64u(enc.encode(JSON.stringify(env))), keyB64: b64u(raw) };
  } finally {
    plain.fill(0);
    raw.fill(0);
  }
}

export async function decryptShare(envelope: string, keyB64: string): Promise<object> {
  const env = JSON.parse(dec.decode(unb64u(envelope))) as Partial<ShareEnvelope>;
  if (env.v !== 1 || typeof env.iv !== 'string' || typeof env.ct !== 'string') throw new Error('bad envelope');
  const key = await crypto.subtle.importKey('raw', unb64u(keyB64), 'AES-GCM', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(env.iv) }, key, unb64u(env.ct));
  return JSON.parse(dec.decode(plain)) as object;
}

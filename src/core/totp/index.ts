/**
 * RFC 4226 HOTP / RFC 6238 TOTP, otpauth:// parsing, Steam Guard variant.
 * Isomorphic and synchronous (@noble/hashes). Never logs secrets.
 */
import { hmac } from '@noble/hashes/hmac';
import { sha1 } from '@noble/hashes/sha1';
import { sha256, sha512 } from '@noble/hashes/sha2';

export type OtpAlgorithm = 'SHA1' | 'SHA256' | 'SHA512';
export type OtpType = 'totp' | 'hotp';

export interface OtpParams {
  type: OtpType;
  /** Base32 secret (uppercase, no padding/whitespace). */
  secret: string;
  algorithm: OtpAlgorithm;
  digits: number;
  /** TOTP period in seconds. */
  period: number;
  /** HOTP counter. */
  counter: number;
  issuer?: string;
  label?: string;
  /** Steam Guard variant (5 chars from the Steam alphabet). */
  steam?: boolean;
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEAM_ALPHABET = '23456789BCDFGHJKMNPQRTVWXY';

export function base32Decode(input: string): Uint8Array {
  const clean = input.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32 character');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

export function base32Encode(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32[(value >>> bits) & 31];
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function normalizeSecret(s: string): string {
  const clean = s.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  base32Decode(clean); // validate
  if (!clean) throw new Error('Empty secret');
  return clean;
}

function defaults(secret: string): OtpParams {
  return {
    type: 'totp',
    secret: normalizeSecret(secret),
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    counter: 0,
  };
}

/** Counter-based: every code works once. */
export const isHotp = (secret: string): boolean => /^otpauth:\/\/hotp\//i.test(secret.trim());

export function parseOtpauth(uri: string): OtpParams {
  const trimmed = uri.trim();
  // Bitwarden writes Steam Guard secrets this way
  if (/^steam:\/\//i.test(trimmed)) return { ...defaults(trimmed.slice(8)), digits: 5, steam: true };
  if (!/^otpauth:\/\//i.test(trimmed)) {
    return defaults(trimmed);
  }
  const u = new URL(trimmed);
  const type = u.hostname.toLowerCase();
  if (type !== 'totp' && type !== 'hotp') throw new Error('Unsupported otpauth type');

  const q = u.searchParams;
  const secret = q.get('secret');
  if (!secret) throw new Error('Missing secret');

  let label = decodeURIComponent(u.pathname.replace(/^\//, ''));
  let issuer = q.get('issuer') ?? undefined;
  const colon = label.indexOf(':');
  if (colon >= 0) {
    const prefix = label.slice(0, colon).trim();
    if (!issuer && prefix) issuer = prefix;
    label = label.slice(colon + 1).trim();
  }

  const algRaw = (q.get('algorithm') ?? 'SHA1').toUpperCase().replace('-', '');
  if (algRaw !== 'SHA1' && algRaw !== 'SHA256' && algRaw !== 'SHA512') {
    throw new Error('Unsupported algorithm');
  }

  // Only Steam itself: "SteamGrid" or an account called steamfan are ordinary 6-digit codes, and so is anything that asks for 6-8 digits.
  const digitsRaw = q.has('digits') ? Number(q.get('digits')) : undefined;
  const steam = q.get('encoder')?.toLowerCase() === 'steam'
    || ((issuer ?? label).trim().toLowerCase() === 'steam' && ![6, 7, 8].includes(digitsRaw ?? 5))
    || (digitsRaw === 5 && /steam/i.test(`${issuer ?? ''} ${label}`)); // "Steam Guard": nobody else uses 5
  const digits = digitsRaw ?? (steam ? 5 : 6);
  if (!steam && ![6, 7, 8].includes(digits)) throw new Error('Unsupported digits');
  const period = q.has('period') ? Number(q.get('period')) : 30;
  if (!Number.isInteger(period) || period <= 0) throw new Error('Invalid period');
  const counter = q.has('counter') ? Number(q.get('counter')) : 0;
  if (type === 'hotp' && (!Number.isInteger(counter) || counter < 0)) throw new Error('Invalid counter');

  const p: OtpParams = {
    type,
    secret: normalizeSecret(secret),
    algorithm: algRaw,
    digits,
    period,
    counter,
    label,
  };
  if (issuer) p.issuer = issuer;
  if (steam) p.steam = true;
  return p;
}

function hashFor(alg: OtpAlgorithm) {
  switch (alg) {
    case 'SHA1': return sha1;
    case 'SHA256': return sha256;
    case 'SHA512': return sha512;
  }
}

function hotpDigest(params: OtpParams, counter: number): Uint8Array {
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(counter), false);
  const mac = hmac(hashFor(params.algorithm), base32Decode(params.secret), msg);
  const offset = mac[mac.length - 1]! & 0x0f;
  return mac.subarray(offset, offset + 4);
}

function hotp(params: OtpParams, counter: number): string {
  const d = hotpDigest(params, counter);
  const bin =
    ((d[0]! & 0x7f) << 24) | (d[1]! << 16) | (d[2]! << 8) | d[3]!;
  if (params.steam) {
    let n = bin >>> 0;
    let out = '';
    for (let i = 0; i < 5; i++) {
      out += STEAM_ALPHABET[n % STEAM_ALPHABET.length];
      n = Math.floor(n / STEAM_ALPHABET.length);
    }
    return out;
  }
  return String(bin % 10 ** params.digits).padStart(params.digits, '0');
}

export function generate(params: OtpParams, atMs: number = Date.now()): string {
  if (params.type === 'hotp') return hotp(params, params.counter);
  const counter = Math.floor(atMs / 1000 / params.period);
  return hotp(params, counter);
}

export function now(
  uri: string,
  atMs: number = Date.now(),
): { code: string; secondsLeft: number } {
  const params = parseOtpauth(uri);
  const code = generate(params, atMs);
  const secondsLeft = params.period - (Math.floor(atMs / 1000) % params.period);
  return { code, secondsLeft };
}

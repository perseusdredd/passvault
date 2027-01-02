import type { VaultItem } from '@core/models/item';
import { b64decode, b64encode } from '@core/crypto/b64';
import { pbkdf2Sha256 } from '@core/crypto/engine';

/**
 * Password-protected export, versioned:
 *   key = PBKDF2-HMAC-SHA256(NFKC(password), salt, iterations) -> AES-256-GCM
 *   ct  = AES-GCM(key, iv, plaintext, aad = header JSON)
 * The header (format, v, kdf, cipher) is bound as AAD so it cannot be altered.
 */
export const ENCRYPTED_EXPORT_FORMAT = 'passvault-encrypted-export';
export const DEFAULT_EXPORT_ITERATIONS = 600_000;
const MAX_ITERATIONS = 10_000_000;

interface Header {
  format: typeof ENCRYPTED_EXPORT_FORMAT;
  v: 1;
  kdf: { algo: 'pbkdf2-sha256'; iterations: number; salt: string };
  cipher: 'aes-256-gcm';
}
export interface EncryptedExport extends Header { iv: string; ct: string }

export class ExportPasswordError extends Error {
  constructor() { super('wrong password or corrupted file'); }
}

const enc = new TextEncoder();
const bs = (u: Uint8Array): BufferSource => u as unknown as BufferSource;
const aad = (h: Header): Uint8Array => enc.encode(JSON.stringify([h.format, h.v, h.kdf.algo, h.kdf.iterations, h.kdf.salt, h.cipher]));

async function aesKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const pw = enc.encode(password.normalize('NFKC'));
  const raw = await pbkdf2Sha256(pw, salt, iterations, 32);
  try {
    return await crypto.subtle.importKey('raw', bs(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
  } finally {
    pw.fill(0);
    raw.fill(0);
  }
}

export async function encryptExport(plaintext: string, password: string, iterations = DEFAULT_EXPORT_ITERATIONS): Promise<string> {
  if (!password) throw new Error('password required');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const header: Header = {
    format: ENCRYPTED_EXPORT_FORMAT, v: 1,
    kdf: { algo: 'pbkdf2-sha256', iterations, salt: b64encode(salt) },
    cipher: 'aes-256-gcm',
  };
  const key = await aesKey(password, salt, iterations);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(aad(header)) }, key, bs(enc.encode(plaintext)));
  const out: EncryptedExport = { ...header, iv: b64encode(iv), ct: b64encode(new Uint8Array(ct)) };
  return JSON.stringify(out, null, 2);
}

/** Cheap check used by the importer before asking for a password. */
export function isEncryptedExport(text: string): boolean {
  try {
    const o = JSON.parse(text.replace(/^﻿/, '')) as Partial<EncryptedExport> | null;
    return !!o && o.format === ENCRYPTED_EXPORT_FORMAT;
  } catch {
    return false;
  }
}

/** Throws ExportPasswordError on wrong password / tampering, Error on malformed or unsupported files. */
export async function decryptExport(text: string, password: string): Promise<string> {
  const o = JSON.parse(text.replace(/^﻿/, '')) as EncryptedExport;
  if (o?.format !== ENCRYPTED_EXPORT_FORMAT) throw new Error('not an encrypted export');
  if (o.v !== 1 || o.cipher !== 'aes-256-gcm' || o.kdf?.algo !== 'pbkdf2-sha256') throw new Error('unsupported export version');
  const it = o.kdf.iterations;
  if (!Number.isInteger(it) || it < 1 || it > MAX_ITERATIONS) throw new Error('bad kdf parameters');
  if (typeof o.iv !== 'string' || typeof o.ct !== 'string' || typeof o.kdf.salt !== 'string') throw new Error('malformed export');
  const header: Header = { format: o.format, v: 1, kdf: { algo: 'pbkdf2-sha256', iterations: it, salt: o.kdf.salt }, cipher: 'aes-256-gcm' };
  const key = await aesKey(password, b64decode(o.kdf.salt), it);
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bs(b64decode(o.iv)), additionalData: bs(aad(header)) }, key, bs(b64decode(o.ct)));
    return new TextDecoder().decode(pt);
  } catch {
    throw new ExportPasswordError();
  }
}

/** Items from PassVault's own JSON export ({ items: VaultItem[] }). Drops entries without the basic shape. */
export function importNative(json: unknown): VaultItem[] {
  const items = (json as { items?: unknown })?.items;
  if (!Array.isArray(items)) return [];
  return items.filter((i): i is VaultItem => {
    const r = i as Partial<VaultItem> | null;
    return !!r && typeof r.type === 'string' && typeof r.title === 'string'
      && Array.isArray(r.sections) && r.sections.every((s) => Array.isArray(s?.fields)) && Array.isArray(r.uris);
  }).map((i) => ({ ...i, tags: Array.isArray(i.tags) ? i.tags : [] }));
}

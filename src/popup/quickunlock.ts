/**
 * Biometric / platform quick-unlock via WebAuthn PRF.
 *
 * The master password is sealed (AES-256-GCM) under a key derived (HKDF) from the
 * authenticator's PRF output; the PRF output only exists after a user-verifying
 * gesture (Windows Hello / Touch ID / ...). Only {credentialId, prfSalt, sealed} are
 * stored; the PRF output and derived key never leave this page's memory.
 *
 * Pure/testable: deriveKey, sealMasterPassword, openMasterPassword, randomPrfSaltB64,
 *   enrollFlow, unlockFlow (WebAuthn injected via QuickUnlockAuthn).
 * Browser-only (NOT unit-tested; needs a real authenticator): enrollCredential,
 *   getPrfOutput, webAuthn.
 */

export type Sealed = { iv: string; ct: string };

export type QuickUnlockErrorCode = 'unsupported' | 'prf-unsupported' | 'cancelled' | 'failed';
export class QuickUnlockError extends Error {
  readonly code: QuickUnlockErrorCode;
  constructor(code: QuickUnlockErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'QuickUnlockError';
    this.code = code;
  }
}

const INFO = new TextEncoder().encode('passvault/quickunlock/v1');

export function b64encode(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
export function b64decode(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
const buf = (u: Uint8Array): BufferSource => u as unknown as BufferSource;

export function randomPrfSaltB64(): string {
  return b64encode(crypto.getRandomValues(new Uint8Array(32)));
}

/** HKDF-SHA256(prfOutput, salt, info='passvault/quickunlock/v1') -> AES-256-GCM key. */
export async function deriveKey(prfOutput: Uint8Array, saltB64: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', buf(prfOutput), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: buf(b64decode(saltB64)), info: buf(INFO) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function sealMasterPassword(key: CryptoKey, password: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buf(iv) }, key, buf(new TextEncoder().encode(password)));
  return { iv: b64encode(iv), ct: b64encode(new Uint8Array(ct)) };
}

export async function openMasterPassword(key: CryptoKey, sealed: Sealed): Promise<string> {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(b64decode(sealed.iv)) }, key, buf(b64decode(sealed.ct)));
  return new TextDecoder().decode(pt);
}

// ---------------- flows (WebAuthn injected) ----------------

export interface QuickUnlockAuthn {
  enrollCredential(accountLabel: string): Promise<{ credentialId: string }>;
  getPrfOutput(credentialId: string, prfSaltB64: string): Promise<Uint8Array>;
}

export interface StoredQuickUnlock {
  credentialId: string | null;
  prfSalt: string | null;
  sealed: Sealed | null;
}

/** Enroll: new credential + new salt, seal the master password. Returns the payload for quickunlock.save. */
export async function enrollFlow(authn: QuickUnlockAuthn, accountLabel: string, masterPassword: string):
  Promise<{ credentialId: string; prfSalt: string; sealed: Sealed }> {
  const { credentialId } = await authn.enrollCredential(accountLabel);
  const prfSalt = randomPrfSaltB64();
  const prf = await authn.getPrfOutput(credentialId, prfSalt);
  const key = await deriveKey(prf, prfSalt);
  const sealed = await sealMasterPassword(key, masterPassword);
  return { credentialId, prfSalt, sealed };
}

/** Unlock: returns the master password, or null when nothing is enrolled. Throws on failure. */
export async function unlockFlow(authn: QuickUnlockAuthn, stored: StoredQuickUnlock): Promise<string | null> {
  if (!stored.credentialId || !stored.prfSalt || !stored.sealed) return null;
  const prf = await authn.getPrfOutput(stored.credentialId, stored.prfSalt);
  const key = await deriveKey(prf, stored.prfSalt);
  return openMasterPassword(key, stored.sealed);
}

// ---------------- WebAuthn seam (browser only, untested) ----------------

type PrfExt = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };

function mapError(e: unknown): QuickUnlockError {
  if (e instanceof QuickUnlockError) return e;
  const name = e instanceof Error ? e.name : '';
  if (name === 'NotAllowedError' || name === 'AbortError') return new QuickUnlockError('cancelled');
  if (name === 'NotSupportedError') return new QuickUnlockError('unsupported');
  return new QuickUnlockError('failed');
}

export function isWebAuthnAvailable(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.credentials && typeof PublicKeyCredential !== 'undefined';
}

/** BROWSER-ONLY. Creates a platform credential with the PRF extension enabled. */
export async function enrollCredential(accountLabel: string): Promise<{ credentialId: string }> {
  if (!isWebAuthnAvailable()) throw new QuickUnlockError('unsupported');
  try {
    const cred = await navigator.credentials.create({
      publicKey: {
        rp: { name: 'PassVault', id: location.hostname },
        user: { id: buf(crypto.getRandomValues(new Uint8Array(16))), name: accountLabel, displayName: accountLabel },
        challenge: buf(crypto.getRandomValues(new Uint8Array(32))),
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
        timeout: 60000,
        extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
      },
    }) as PublicKeyCredential | null;
    if (!cred) throw new QuickUnlockError('failed');
    const ext = cred.getClientExtensionResults() as PrfExt;
    if (!ext.prf || ext.prf.enabled === false) throw new QuickUnlockError('prf-unsupported');
    return { credentialId: b64encode(new Uint8Array(cred.rawId)) };
  } catch (e) { throw mapError(e); }
}

/** BROWSER-ONLY. Prompts for the biometric and returns the 32-byte PRF output for the salt. */
export async function getPrfOutput(credentialId: string, prfSaltB64: string): Promise<Uint8Array> {
  if (!isWebAuthnAvailable()) throw new QuickUnlockError('unsupported');
  try {
    const cred = await navigator.credentials.get({
      publicKey: {
        rpId: location.hostname,
        challenge: buf(crypto.getRandomValues(new Uint8Array(32))),
        allowCredentials: [{ type: 'public-key', id: buf(b64decode(credentialId)) }],
        userVerification: 'required',
        timeout: 60000,
        extensions: { prf: { eval: { first: buf(b64decode(prfSaltB64)) } } } as AuthenticationExtensionsClientInputs,
      },
    }) as PublicKeyCredential | null;
    if (!cred) throw new QuickUnlockError('failed');
    const first = (cred.getClientExtensionResults() as PrfExt).prf?.results?.first;
    if (!first) throw new QuickUnlockError('prf-unsupported');
    return new Uint8Array(first);
  } catch (e) { throw mapError(e); }
}

const browserAuthn: QuickUnlockAuthn = { enrollCredential, getPrfOutput };

type TauriInvoke = (cmd: string, args?: object) => Promise<unknown>;
const tauriInvoke = (): TauriInvoke | undefined =>
  (globalThis as unknown as { __TAURI_INTERNALS__?: { invoke: TauriInvoke } }).__TAURI_INTERNALS__?.invoke;

/** Desktop (Tauri): the Windows platform authenticator has no WebAuthn PRF, so Rust signs a challenge
 *  with a Windows Hello key and returns SHA-256(signature) as the 32-byte secret. */
const desktopAuthn: QuickUnlockAuthn = {
  async enrollCredential() {
    try { await tauriInvoke()!('hello_enroll'); } catch (e) { throw helloError(e); }
    return { credentialId: 'windows-hello' };
  },
  async getPrfOutput(_credentialId, prfSaltB64) {
    try {
      const out = await tauriInvoke()!('hello_sign', { challenge: Array.from(b64decode(prfSaltB64)) }) as number[];
      return Uint8Array.from(out);
    } catch (e) { throw helloError(e); }
  },
};

function helloError(e: unknown): QuickUnlockError {
  const m = String(e);
  if (m === 'cancelled') return new QuickUnlockError('cancelled');
  if (m === 'unsupported') return new QuickUnlockError('unsupported');
  return new QuickUnlockError('failed');
}

export const webAuthn: QuickUnlockAuthn = tauriInvoke() ? desktopAuthn : browserAuthn;

/** Maps any thrown error to a strings.ts key. */
export function quickUnlockErrorKey(e: unknown): 'qu.prfUnsupported' | 'qu.unsupported' | 'qu.cancelled' | 'qu.failed' {
  if (e instanceof QuickUnlockError) {
    if (e.code === 'prf-unsupported') return 'qu.prfUnsupported';
    if (e.code === 'unsupported') return 'qu.unsupported';
    if (e.code === 'cancelled') return 'qu.cancelled';
  }
  return 'qu.failed';
}

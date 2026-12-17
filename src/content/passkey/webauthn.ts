/** Software WebAuthn authenticator (ES256 / P-256) built on Web Crypto. */
import { getDomain, parse } from 'tldts';
import type { PasskeyRecord } from '@core/models/item';
import { toB64url, type Bytes } from './b64url';
import { cborEncode } from './cbor';
import type {
  CreationOptionsJSON, RequestOptionsJSON, RegistrationResultJSON, AssertionResultJSON,
} from './messages';

export const FLAG_UP = 0x01;
export const FLAG_UV = 0x04;
export const FLAG_AT = 0x40;
const ES256 = -7;

const enc = new TextEncoder();

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

async function sha256(data: Uint8Array): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>));
}

export function buildClientDataJSON(
  type: 'webauthn.create' | 'webauthn.get',
  challenge: string | Uint8Array,
  origin: string,
  crossOrigin = false,
  topOrigin?: string,
): Bytes {
  const ch = typeof challenge === 'string' ? challenge : toB64url(challenge);
  const cd: Record<string, unknown> = { type, challenge: ch, origin, crossOrigin };
  if (crossOrigin && topOrigin) cd.topOrigin = topOrigin;
  return enc.encode(JSON.stringify(cd));
}

/**
 * The authenticator cannot or should not handle this request. The background handler maps it
 * to the 'declined' reply (message === 'declined') so the page falls back to its native authenticator.
 */
export class DeclinedError extends Error {
  readonly declined = true as const;
  constructor(readonly reason: string) {
    super('declined');
    this.name = 'DeclinedError';
  }
}

/** A WebAuthn DOMException-style failure the handler should surface (not decline). */
export class PasskeyError extends Error {
  constructor(readonly code: 'InvalidStateError' | 'SecurityError' | 'NotAllowedError', message: string) {
    super(`${code}: ${message}`);
    this.name = 'PasskeyError';
  }
}

export const isDeclined = (e: unknown): e is DeclinedError =>
  e instanceof DeclinedError || (e as { declined?: unknown } | null)?.declined === true;

export interface FrameContext { crossOrigin: boolean; topOrigin?: string }

/** Detect whether we run in a cross-origin frame. Same-origin when no window exists. */
export function detectFrameContext(origin: string): FrameContext {
  try {
    if (typeof window === 'undefined' || window.top === window) return { crossOrigin: false };
    let top: string | undefined;
    try { top = window.top?.location.origin; } catch { /* cross-origin: access throws */ }
    if (!top) {
      const anc = (window.location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
      if (anc && anc.length > 0) top = anc[anc.length - 1];
    }
    if (!top) return { crossOrigin: true };
    return top !== origin ? { crossOrigin: true, topOrigin: top } : { crossOrigin: false };
  } catch {
    return { crossOrigin: true };
  }
}

/** True when rpId has no registrable domain under the full Public Suffix List (private suffixes included). */
export function isPublicSuffix(rpId: string): boolean {
  return getDomain(rpId.toLowerCase(), { allowPrivateDomains: true }) === null;
}

/** Opaque ('null') or unparseable origins cannot host a credential; callers decline. */
function hostOf(origin: string): string {
  if (!origin || origin === 'null') throw new DeclinedError('opaque origin');
  try { return new URL(origin).hostname.toLowerCase(); } catch { throw new DeclinedError('invalid origin'); }
}

/**
 * Effective rpId, enforcing the WebAuthn registrable-suffix rule: the origin host must equal
 * rpId or end with '.'+rpId, and rpId must not be a public suffix.
 */
export function resolveRpId(requested: string | undefined, origin: string): string {
  const host = hostOf(origin);
  if (requested === undefined || requested === '') return host;
  const rpId = requested.toLowerCase();
  if (rpId === host) return rpId;
  // an IP address has no parent domain: only the exact host is allowed
  if (parse(host).isIp) throw new DeclinedError('rpId must equal an IP host');
  if (!host.endsWith('.' + rpId)) throw new DeclinedError('rpId is not a suffix of the origin host');
  if (isPublicSuffix(rpId)) throw new DeclinedError('rpId is a public suffix');
  return rpId;
}

function u32be(n: number): Bytes {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0, false);
  return b;
}

/** ECDSA raw (r||s, 64 bytes) -> ASN.1 DER, as WebAuthn requires. */
export function rawToDer(raw: Uint8Array): Bytes {
  const int = (b: Uint8Array): Bytes => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    let v: Uint8Array = b.slice(i);
    if ((v[0] ?? 0) & 0x80) v = concat(Uint8Array.of(0), v);
    return concat(Uint8Array.of(0x02, v.length), v);
  };
  const body = concat(int(raw.slice(0, 32)), int(raw.slice(32, 64)));
  return concat(Uint8Array.of(0x30, body.length), body);
}

/** ASN.1 DER ECDSA signature -> raw r||s (64 bytes). Used by tests / verifiers. */
export function derToRaw(der: Uint8Array): Bytes {
  let p = 2;
  if (((der[1] ?? 0) & 0x80) !== 0) p = 2 + ((der[1] ?? 0) & 0x7f);
  const out = new Uint8Array(64);
  for (let k = 0; k < 2; k++) {
    if (der[p++] !== 0x02) throw new Error('der: expected INTEGER');
    let len = der[p++] ?? 0;
    let start = p;
    while (len > 32 && der[start] === 0) { start++; len--; }
    out.set(der.slice(start, start + len), k * 32 + (32 - len));
    p = start + len;
  }
  return out;
}

export interface CreateResult {
  credential: RegistrationResultJSON;
  /** PKCS#8 private key; the vault must seal it. Never log. */
  privateKeyPkcs8: Bytes;
  /** PasskeyRecord minus the sealed privateKey (vault adds it). */
  record: Omit<PasskeyRecord, 'privateKey'>;
}

export interface CreateContext {
  /** credentialIds (base64url) the vault already holds for this rpId; used for excludeCredentials. */
  existingCredentialIds?: Iterable<string>;
  /** Set the WebAuthn UV flag only when the user really re-verified (consent window). Default: cleared. */
  uv?: boolean;
  /** Override frame detection (the background has no window). */
  frame?: FrameContext;
}

export async function createCredential(
  options: CreationOptionsJSON, origin: string, ctx: CreateContext = {},
): Promise<CreateResult> {
  const rpId = resolveRpId(options.rp.id, origin);
  // No ES256: the native authenticator may support another algorithm, so decline (fallback).
  if (options.pubKeyCredParams.length > 0 && !options.pubKeyCredParams.some((p) => p.alg === ES256)) {
    throw new DeclinedError('unsupported algorithm');
  }
  if (options.excludeCredentials?.length && ctx.existingCredentialIds) {
    const have = new Set(ctx.existingCredentialIds);
    if (options.excludeCredentials.some((d) => have.has(d.id))) {
      throw new PasskeyError('InvalidStateError', 'credential already registered');
    }
  }
  const frame = ctx.frame ?? detectFrameContext(origin);
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));
  const rawPub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)); // 0x04||x||y
  const credentialId = crypto.getRandomValues(new Uint8Array(32));

  const cose = cborEncode(new Map<number, number | Uint8Array>([
    [1, 2], [3, ES256], [-1, 1], [-2, rawPub.slice(1, 33)], [-3, rawPub.slice(33, 65)],
  ]));
  const credIdLen = Uint8Array.of(credentialId.length >> 8, credentialId.length & 0xff);
  const authData = concat(
    await sha256(enc.encode(rpId)),
    Uint8Array.of(FLAG_UP | (ctx.uv === true ? FLAG_UV : 0) | FLAG_AT),
    u32be(0),
    new Uint8Array(16),
    credIdLen, credentialId, cose,
  );
  const attestationObject = cborEncode({ fmt: 'none', attStmt: {}, authData });
  const clientDataJSON = buildClientDataJSON('webauthn.create', options.challenge, origin, frame.crossOrigin, frame.topOrigin);
  const id = toB64url(credentialId);

  return {
    credential: {
      id, rawId: id, type: 'public-key', authenticatorAttachment: 'platform',
      response: {
        clientDataJSON: toB64url(clientDataJSON),
        attestationObject: toB64url(attestationObject),
        authenticatorData: toB64url(authData),
        publicKey: toB64url(spki),
        publicKeyAlgorithm: ES256,
        transports: ['internal'],
      },
      clientExtensionResults: {},
    },
    privateKeyPkcs8: pkcs8,
    record: {
      credentialId: id,
      rpId,
      userHandle: options.user.id,
      userName: options.user.name,
      publicKey: toB64url(spki),
      signCount: 0,
      createdAt: Date.now(),
    },
  };
}

export type AssertionRecord =
  Pick<PasskeyRecord, 'credentialId' | 'rpId' | 'userHandle' | 'signCount'> & { privateKeyPkcs8: Uint8Array };

export interface AssertionResult {
  assertion: AssertionResultJSON;
  signCount: number;
}

export async function getAssertion(
  options: RequestOptionsJSON, origin: string, record: AssertionRecord, ctx: { frame?: FrameContext; uv?: boolean } = {},
): Promise<AssertionResult> {
  const rpId = resolveRpId(options.rpId, origin);
  if (rpId !== record.rpId) throw new Error('SecurityError: rpId mismatch');
  // Synced platform passkeys always report 0; avoids counter races/rollback (SECURITY-REVIEW M3).
  const signCount = 0;
  const frame = ctx.frame ?? detectFrameContext(origin);
  const authData = concat(
    await sha256(enc.encode(rpId)),
    Uint8Array.of(FLAG_UP | (ctx.uv === true ? FLAG_UV : 0)),
    u32be(signCount),
  );
  const clientDataJSON = buildClientDataJSON('webauthn.get', options.challenge, origin, frame.crossOrigin, frame.topOrigin);
  const signed = concat(authData, await sha256(clientDataJSON));
  const key = await crypto.subtle.importKey(
    'pkcs8', record.privateKeyPkcs8 as Uint8Array<ArrayBuffer>,
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'],
  );
  const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, signed));
  return {
    signCount,
    assertion: {
      id: record.credentialId, rawId: record.credentialId, type: 'public-key',
      authenticatorAttachment: 'platform',
      response: {
        authenticatorData: toB64url(authData),
        clientDataJSON: toB64url(clientDataJSON),
        signature: toB64url(rawToDer(raw)),
        userHandle: record.userHandle || null,
      },
      clientExtensionResults: {},
    },
  };
}

export const isUVPAA = async (): Promise<boolean> => true;
export const isConditionalMediationAvailable = async (): Promise<boolean> => true;

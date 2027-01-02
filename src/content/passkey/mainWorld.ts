/**
 * Runs in the page MAIN world. Replaces navigator.credentials.create/get and the
 * PublicKeyCredential capability probes, relaying WebAuthn calls to the isolated-world
 * bridge over window.postMessage. Falls back to the saved originals when the vault declines.
 */
import { toB64url, fromB64urlToBuffer } from './b64url';
import {
  MSG_SOURCE_MAIN, isReply,
  type CreationOptionsJSON, type RequestOptionsJSON, type PkCredentialDescriptorJSON,
  type RegistrationResultJSON, type AssertionResultJSON, type PasskeyReply,
} from './messages';

const ACK_TIMEOUT_MS = 1500;

type Descriptor = { type: string; id: BufferSource; transports?: string[] };

function bufToB64(b: BufferSource): string {
  return toB64url(b as ArrayBuffer | ArrayBufferView);
}

function serDescriptors(list: Descriptor[] | undefined): PkCredentialDescriptorJSON[] | undefined {
  return list?.map((d) => ({ type: d.type, id: bufToB64(d.id), transports: d.transports }));
}

export function serializeCreation(pk: PublicKeyCredentialCreationOptions, mediation?: string): CreationOptionsJSON {
  return {
    rp: { id: pk.rp.id, name: pk.rp.name },
    user: { id: bufToB64(pk.user.id), name: pk.user.name, displayName: pk.user.displayName },
    challenge: bufToB64(pk.challenge),
    pubKeyCredParams: pk.pubKeyCredParams.map((p) => ({ type: p.type, alg: p.alg })),
    excludeCredentials: serDescriptors(pk.excludeCredentials as Descriptor[] | undefined),
    authenticatorSelection: pk.authenticatorSelection as Record<string, unknown> | undefined,
    attestation: pk.attestation,
    timeout: pk.timeout,
    mediation,
  };
}

export function serializeRequest(pk: PublicKeyCredentialRequestOptions, mediation?: string): RequestOptionsJSON {
  return {
    challenge: bufToB64(pk.challenge),
    rpId: pk.rpId,
    allowCredentials: serDescriptors(pk.allowCredentials as Descriptor[] | undefined),
    userVerification: pk.userVerification,
    timeout: pk.timeout,
    mediation,
  };
}

function makeNonce(): string {
  return toB64url(crypto.getRandomValues(new Uint8Array(18)));
}

type Outcome = { kind: 'fallback' } | { kind: 'ok'; reply: Extract<PasskeyReply, { dir: 'res'; ok: true }> }
  | { kind: 'error'; message: string };

function relay(kind: 'create' | 'get', options: CreationOptionsJSON | RequestOptionsJSON, signal?: AbortSignal | null): Promise<Outcome> {
  return new Promise<Outcome>((resolve, reject) => {
    const nonce = makeNonce();
    let acked = false;
    const done = (fn: () => void): void => {
      window.removeEventListener('message', onMsg);
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = (): void => done(() => {
      window.postMessage({ source: MSG_SOURCE_MAIN, dir: 'cancel', nonce }, window.location.origin);
      // what a native call rejects with: the page's own reason when it gave one
      reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
    });
    const onMsg = (ev: MessageEvent): void => {
      if (ev.source !== window || !isReply(ev.data) || ev.data.nonce !== nonce) return;
      const r = ev.data;
      if (r.dir === 'ack') { acked = true; clearTimeout(timer); return; }
      if (r.ok) done(() => resolve({ kind: 'ok', reply: r }));
      else if (r.declined) done(() => resolve({ kind: 'fallback' }));
      else done(() => resolve({ kind: 'error', message: r.error ?? 'NotAllowedError' }));
    };
    const timer = setTimeout(() => { if (!acked) done(() => resolve({ kind: 'fallback' })); }, ACK_TIMEOUT_MS);
    // Opaque origin (sandboxed frame): postMessage to 'null' throws; let the native authenticator run.
    if (window.location.origin === 'null') { done(() => resolve({ kind: 'fallback' })); return; }
    if (signal?.aborted) { done(() => reject(signal.reason)); return; }
    signal?.addEventListener('abort', onAbort);
    window.addEventListener('message', onMsg);
    window.postMessage({ source: MSG_SOURCE_MAIN, dir: 'req', nonce, kind, options }, window.location.origin);
  });
}

function decorate<T extends object>(obj: T, proto: object | undefined): T {
  try { if (proto) Object.setPrototypeOf(obj, proto); } catch { /* keep plain object */ }
  return obj;
}

export function rebuildRegistration(r: RegistrationResultJSON): PublicKeyCredential {
  const resp = {
    clientDataJSON: fromB64urlToBuffer(r.response.clientDataJSON),
    attestationObject: fromB64urlToBuffer(r.response.attestationObject),
    getTransports: () => [...r.response.transports],
    getAuthenticatorData: () => fromB64urlToBuffer(r.response.authenticatorData),
    getPublicKey: () => fromB64urlToBuffer(r.response.publicKey),
    getPublicKeyAlgorithm: () => r.response.publicKeyAlgorithm,
  };
  decorate(resp, (window as unknown as { AuthenticatorAttestationResponse?: { prototype: object } })
    .AuthenticatorAttestationResponse?.prototype);
  const cred = {
    id: r.id,
    rawId: fromB64urlToBuffer(r.rawId),
    type: r.type,
    authenticatorAttachment: r.authenticatorAttachment,
    response: resp,
    getClientExtensionResults: () => ({ ...r.clientExtensionResults }),
    toJSON: () => ({ ...r }),
  };
  return decorate(cred, window.PublicKeyCredential?.prototype) as unknown as PublicKeyCredential;
}

export function rebuildAssertion(r: AssertionResultJSON): PublicKeyCredential {
  const resp = {
    clientDataJSON: fromB64urlToBuffer(r.response.clientDataJSON),
    authenticatorData: fromB64urlToBuffer(r.response.authenticatorData),
    signature: fromB64urlToBuffer(r.response.signature),
    userHandle: r.response.userHandle ? fromB64urlToBuffer(r.response.userHandle) : null,
  };
  decorate(resp, (window as unknown as { AuthenticatorAssertionResponse?: { prototype: object } })
    .AuthenticatorAssertionResponse?.prototype);
  const cred = {
    id: r.id,
    rawId: fromB64urlToBuffer(r.rawId),
    type: r.type,
    authenticatorAttachment: r.authenticatorAttachment,
    response: resp,
    getClientExtensionResults: () => ({ ...r.clientExtensionResults }),
    toJSON: () => ({ ...r }),
  };
  return decorate(cred, window.PublicKeyCredential?.prototype) as unknown as PublicKeyCredential;
}

/** Closure-scoped guard (not page-visible, not pre-settable): wrappers we installed. */
const installedWrappers = new WeakSet<object>();

function errorName(message: string): string {
  const m = /^(InvalidStateError|SecurityError|NotSupportedError)\b/.exec(message);
  return m?.[1] ?? 'NotAllowedError';
}

/** An embedding page can forbid passkeys in a frame; the browser's own call then gives the right error. */
function allowed(feature: string): boolean {
  const fp = (document as unknown as { featurePolicy?: { allowsFeature(f: string): boolean; features(): string[] } }).featurePolicy;
  return !fp || !fp.features().includes(feature) || fp.allowsFeature(feature);
}

/** Install the overrides. Idempotent. */
export function installMainWorld(): void {
  if (!navigator.credentials || typeof PublicKeyCredential === 'undefined') return;
  const creds = navigator.credentials;
  if (installedWrappers.has(creds.create) || installedWrappers.has(creds.get)) return;
  const origCreate = creds.create.bind(creds);
  const origGet = creds.get.bind(creds);
  const origUvpaa = PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.bind(PublicKeyCredential);

  const define = (target: object, name: string, value: unknown): void => {
    try {
      Object.defineProperty(target, name, { value, configurable: true, writable: true });
    } catch { /* non-configurable; leave original */ }
  };

  const create = async function create(options?: CredentialCreationOptions): Promise<Credential | null> {
    const pk = options?.publicKey;
    if (!pk || !allowed('publickey-credentials-create')) return origCreate(options);
    try {
      const out = await relay('create', serializeCreation(pk, (options as { mediation?: string }).mediation), options.signal);
      if (out.kind === 'fallback') return origCreate(options);
      if (out.kind === 'error') throw new DOMException(out.message, errorName(out.message));
      if (out.reply.kind !== 'create') return origCreate(options);
      return rebuildRegistration(out.reply.result);
    } catch (e) {
      if (e instanceof DOMException || options.signal?.aborted) throw e;
      return origCreate(options);
    }
  };
  installedWrappers.add(create);
  define(creds, 'create', create);

  /** PassVault's menu and the browser's own wait side by side; the first pick wins and ends the other. */
  const inMenu = async (options: CredentialRequestOptions, pk: PublicKeyCredentialRequestOptions): Promise<Credential | null> => {
    options.signal?.throwIfAborted();
    const [ours, native] = [new AbortController(), new AbortController()];
    const onAbort = (): void => { ours.abort(options.signal!.reason); native.abort(options.signal!.reason); };
    options.signal?.addEventListener('abort', onAbort);
    try {
      return await Promise.any([
        relay('get', serializeRequest(pk, 'conditional'), ours.signal).then((out) => {
          if (out.kind !== 'ok' || out.reply.kind !== 'get') throw new Error('not ours');
          return rebuildAssertion(out.reply.result) as Credential;
        }),
        origGet({ ...options, signal: native.signal }),
      ]);
    } catch (e) {
      throw options.signal?.aborted ? options.signal.reason : (e as AggregateError).errors[1]; // what the browser says
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
      ours.abort();
      native.abort();
    }
  };

  const get = async function get(options?: CredentialRequestOptions): Promise<Credential | null> {
    const pk = options?.publicKey;
    if (!pk || !allowed('publickey-credentials-get')) return origGet(options);
    if (options.mediation === 'conditional') return inMenu(options, pk);
    try {
      const out = await relay('get', serializeRequest(pk, options.mediation), options.signal);
      if (out.kind === 'fallback') return origGet(options);
      if (out.kind === 'error') throw new DOMException(out.message, errorName(out.message));
      if (out.reply.kind !== 'get') return origGet(options);
      return rebuildAssertion(out.reply.result);
    } catch (e) {
      if (e instanceof DOMException || options.signal?.aborted) throw e;
      return origGet(options);
    }
  };
  installedWrappers.add(get);
  define(creds, 'get', get);

  define(PublicKeyCredential, 'isConditionalMediationAvailable', async (): Promise<boolean> => true);
  define(PublicKeyCredential, 'isUserVerifyingPlatformAuthenticatorAvailable', async (): Promise<boolean> => {
    try { if (origUvpaa && (await origUvpaa())) return true; } catch { /* ignore */ }
    return true;
  });
}

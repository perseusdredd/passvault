/**
 * window.postMessage protocol between the MAIN-world script and the isolated-world bridge.
 * All binary data is base64url. Every request carries a random nonce echoed by the reply.
 */
export const MSG_SOURCE_MAIN = 'passvault-webauthn-main' as const;
export const MSG_SOURCE_BRIDGE = 'passvault-webauthn-bridge' as const;

export type PasskeyKind = 'create' | 'get';

export interface PkCredentialDescriptorJSON { type: string; id: string; transports?: string[] }

export interface CreationOptionsJSON {
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  challenge: string;
  pubKeyCredParams: Array<{ type: string; alg: number }>;
  excludeCredentials?: PkCredentialDescriptorJSON[];
  authenticatorSelection?: Record<string, unknown>;
  attestation?: string;
  timeout?: number;
  extensions?: Record<string, unknown>;
  /** 'conditional': the site upgrades to a passkey on its own, without a click */
  mediation?: string;
}

export interface RequestOptionsJSON {
  challenge: string;
  rpId?: string;
  allowCredentials?: PkCredentialDescriptorJSON[];
  userVerification?: string;
  timeout?: number;
  extensions?: Record<string, unknown>;
  /** set by mainWorld when the page asked for conditional mediation */
  mediation?: string;
}

export interface RegistrationResultJSON {
  id: string;
  rawId: string;
  type: 'public-key';
  authenticatorAttachment: 'platform';
  response: {
    clientDataJSON: string;
    attestationObject: string;
    authenticatorData: string;
    publicKey: string;
    publicKeyAlgorithm: number;
    transports: string[];
  };
  clientExtensionResults: Record<string, unknown>;
}

export interface AssertionResultJSON {
  id: string;
  rawId: string;
  type: 'public-key';
  authenticatorAttachment: 'platform';
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle: string | null;
  };
  clientExtensionResults: Record<string, unknown>;
}

export type PasskeyRequest =
  | { source: typeof MSG_SOURCE_MAIN; dir: 'req'; nonce: string; kind: 'create'; options: CreationOptionsJSON }
  | { source: typeof MSG_SOURCE_MAIN; dir: 'req'; nonce: string; kind: 'get'; options: RequestOptionsJSON };

/** `ack` is sent immediately so the page knows a bridge exists; `res` carries the outcome. */
export type PasskeyReply =
  | { source: typeof MSG_SOURCE_BRIDGE; dir: 'ack'; nonce: string }
  | { source: typeof MSG_SOURCE_BRIDGE; dir: 'res'; nonce: string; ok: true; kind: 'create'; result: RegistrationResultJSON }
  | { source: typeof MSG_SOURCE_BRIDGE; dir: 'res'; nonce: string; ok: true; kind: 'get'; result: AssertionResultJSON }
  | { source: typeof MSG_SOURCE_BRIDGE; dir: 'res'; nonce: string; ok: false; declined: boolean; error?: string };

/** The page aborted the request with this nonce. */
export function isCancel(d: unknown): d is { source: typeof MSG_SOURCE_MAIN; dir: 'cancel'; nonce: string } {
  const o = d as { source?: unknown; dir?: unknown; nonce?: unknown } | null;
  return !!o && typeof o === 'object' && o.source === MSG_SOURCE_MAIN && o.dir === 'cancel' && typeof o.nonce === 'string';
}

export function isRequest(d: unknown): d is PasskeyRequest {
  const o = d as Partial<PasskeyRequest> | null;
  return !!o && typeof o === 'object' && o.source === MSG_SOURCE_MAIN && o.dir === 'req'
    && typeof o.nonce === 'string' && (o.kind === 'create' || o.kind === 'get');
}

export function isReply(d: unknown): d is PasskeyReply {
  const o = d as Partial<PasskeyReply> | null;
  return !!o && typeof o === 'object' && o.source === MSG_SOURCE_BRIDGE
    && typeof o.nonce === 'string' && (o.dir === 'ack' || o.dir === 'res');
}

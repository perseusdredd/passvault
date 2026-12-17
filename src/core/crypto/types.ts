/**
 * Crypto engine contract. Implementations live in this folder and MUST NOT leak
 * plaintext outside the background service worker. Everything here is the stable
 * seam other modules build against — do not change signatures without updating
 * ARCHITECTURE.md and notifying dependent modules.
 */

/** Base64url-encoded bytes, used for all persisted/transported binary material. */
export type B64 = string;

/** Argon2id parameters persisted alongside the account so unlock is reproducible. */
export interface KdfParams {
  algo: 'argon2id' | 'pbkdf2';
  salt: B64;
  /** argon2id: memory in KiB; pbkdf2: ignored */
  memoryKiB?: number;
  /** argon2id: iterations (time cost); pbkdf2: iteration count */
  iterations: number;
  /** argon2id: parallelism */
  parallelism?: number;
  /** derived key length in bytes (32 for AES-256) */
  keyLen: number;
}

/** AES-256-GCM ciphertext envelope. */
export interface Sealed {
  v: 1;
  /** 12-byte nonce */
  iv: B64;
  /** ciphertext || 16-byte tag */
  ct: B64;
  /** optional associated data bound into the tag */
  aad?: B64;
}

/** A symmetric key held only in worker memory. Never serialized raw. */
export type RawKey = CryptoKey;

export interface CryptoEngine {
  // --- key derivation (two-secret unlock) ---
  deriveAccountKey(masterPassword: string, secretKey: B64, kdf: KdfParams): Promise<RawKey>;
  /** server login secret (separate HKDF branch from the account key), base64 */
  deriveAuthKey(masterPassword: string, secretKey: B64, kdf: KdfParams): Promise<B64>;
  generateSecretKey(): B64;
  newKdfParams(): KdfParams;

  // --- symmetric seal/open ---
  seal(key: RawKey, plaintext: Uint8Array, aad?: Uint8Array): Promise<Sealed>;
  open(key: RawKey, sealed: Sealed, aad?: Uint8Array): Promise<Uint8Array>;

  // --- key hierarchy: item keys wrapped by vault keys wrapped by account key ---
  generateItemKey(): Promise<RawKey>;
  wrapKey(wrappingKey: RawKey, keyToWrap: RawKey, aad?: Uint8Array): Promise<Sealed>;
  unwrapKey(wrappingKey: RawKey, wrapped: Sealed, aad?: Uint8Array): Promise<RawKey>;

  // --- account-to-account sharing (RSA-OAEP hybrid) ---
  generateAccountKeyPair(): Promise<{ publicKeyB64: B64; privateKeyPkcs8B64: B64 }>;
  /** true iff the SPKI public key is the public half of the PKCS8 private key (binds a published key to its private key) */
  publicKeyMatchesPrivate(publicKeyB64: B64, privateKeyPkcs8B64: B64): Promise<boolean>;
  hybridSealTo(recipientPublicKeyB64: B64, plaintext: Uint8Array): Promise<B64>;
  hybridOpen(privateKeyPkcs8B64: B64, envelopeB64: B64): Promise<Uint8Array>;

  // --- helpers ---
  randomBytes(n: number): Uint8Array;
  zero(buf: Uint8Array): void;
}

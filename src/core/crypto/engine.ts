import { argon2id } from 'hash-wasm';
import { b64decode, b64encode } from './b64';
import * as hybrid from './hybrid';
import type { B64, CryptoEngine, KdfParams, RawKey, Sealed } from '@core/crypto/types';

const enc = new TextEncoder();
const IV_LEN = 12;
const HKDF_INFO = enc.encode('passvault/v1/account-key');
const AUTH_INFO = enc.encode('passvault/v1/auth-key');

/** Web Crypto BufferSource typing helper (TS 5.7+ distinguishes ArrayBuffer-backed views). */
const bs = (u: Uint8Array): BufferSource => u as unknown as BufferSource;

/** Plain PBKDF2-HMAC-SHA256 (exported for known-answer testing). */
/** Upper limits (same as the server's validKdf): a hostile or broken server must not make us allocate GBs or spin for hours. */
export function assertKdfBounds(kdf: KdfParams): void {
  const int = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
  const ok = int(kdf.keyLen, 16, 64) && (kdf.algo === 'argon2id'
    ? int(kdf.iterations, 1, 20) && int(kdf.memoryKiB ?? 65536, 8, 1_048_576) && int(kdf.parallelism ?? 1, 1, 8)
    : kdf.algo === 'pbkdf2' ? int(kdf.iterations, 1, 10_000_000) : false);
  if (!ok) throw new Error('kdf parameters out of range');
}

export async function pbkdf2Sha256(
  password: Uint8Array,
  salt: Uint8Array,
  iterations: number,
  keyLen: number,
): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey('raw', bs(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: bs(salt), iterations },
    base,
    keyLen * 8,
  );
  return new Uint8Array(bits);
}

export class WebCryptoEngine implements CryptoEngine {
  /**
   * Two-secret scheme:
   *   stretched  = KDF(NFKC(masterPassword), kdf.salt)          // Argon2id or PBKDF2
   *   accountKey = HKDF-SHA256(ikm = stretched,
   *                            salt = secretKey bytes,
   *                            info = "passvault/v1/account-key") -> AES-256-GCM
   * The Secret Key enters as the HKDF salt, so the final key depends on both secrets
   * and a server-side attacker lacking the Secret Key cannot verify password guesses.
   * Returned key is non-extractable.
   */
  async deriveAccountKey(masterPassword: string, secretKey: B64, kdf: KdfParams): Promise<RawKey> {
    return this.fromPassword(masterPassword, secretKey, kdf, (ikm, sk) =>
      crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: bs(sk), info: bs(HKDF_INFO) },
        ikm,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      ),
    );
  }

  /**
   * Server login secret: same stretched password + Secret Key, separate HKDF branch, so the
   * server can check it without ever being able to derive the account (encryption) key.
   */
  async deriveAuthKey(masterPassword: string, secretKey: B64, kdf: KdfParams): Promise<B64> {
    return this.fromPassword(masterPassword, secretKey, kdf, async (ikm, sk) =>
      b64encode(new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: bs(sk), info: bs(AUTH_INFO) }, ikm, 256))),
    );
  }

  private async fromPassword<T>(masterPassword: string, secretKey: B64, kdf: KdfParams, use: (ikm: CryptoKey, sk: Uint8Array) => Promise<T>): Promise<T> {
    assertKdfBounds(kdf); // params can come from the server (prelogin, a synced blob): never let them hang the app
    const pw = enc.encode(masterPassword.normalize('NFKC'));
    const salt = b64decode(kdf.salt);
    const sk = b64decode(secretKey);
    let stretched: Uint8Array | undefined;
    try {
      if (kdf.algo === 'argon2id') {
        stretched = await argon2id({
          password: pw,
          salt,
          parallelism: kdf.parallelism ?? 1,
          iterations: kdf.iterations,
          memorySize: kdf.memoryKiB ?? 65536,
          hashLength: kdf.keyLen,
          outputType: 'binary',
        });
      } else if (kdf.algo === 'pbkdf2') {
        stretched = await pbkdf2Sha256(pw, salt, kdf.iterations, kdf.keyLen);
      } else {
        throw new Error('unsupported kdf algo');
      }
      const ikm = await crypto.subtle.importKey('raw', bs(stretched), 'HKDF', false, ['deriveKey', 'deriveBits']);
      return await use(ikm, sk);
    } finally {
      pw.fill(0);
      sk.fill(0);
      stretched?.fill(0);
    }
  }

  /** 20 random bytes (160 bits) as base64url. */
  generateSecretKey(): B64 {
    return b64encode(this.randomBytes(20));
  }

  newKdfParams(): KdfParams {
    return {
      algo: 'argon2id',
      salt: b64encode(this.randomBytes(16)),
      memoryKiB: 65536,
      iterations: 3,
      parallelism: 1,
      keyLen: 32,
    };
  }

  async seal(key: RawKey, plaintext: Uint8Array, aad?: Uint8Array): Promise<Sealed> {
    const iv = this.randomBytes(IV_LEN);
    const params: AesGcmParams = { name: 'AES-GCM', iv: bs(iv), tagLength: 128 };
    if (aad) params.additionalData = bs(aad);
    const ct = new Uint8Array(await crypto.subtle.encrypt(params, key, bs(plaintext)));
    const sealed: Sealed = { v: 1, iv: b64encode(iv), ct: b64encode(ct) };
    if (aad) sealed.aad = b64encode(aad);
    return sealed;
  }

  async open(key: RawKey, sealed: Sealed, aad?: Uint8Array): Promise<Uint8Array> {
    if (sealed.v !== 1) throw new Error('unsupported sealed version');
    const params: AesGcmParams = { name: 'AES-GCM', iv: bs(b64decode(sealed.iv)), tagLength: 128 };
    if (aad) params.additionalData = bs(aad);
    return new Uint8Array(await crypto.subtle.decrypt(params, key, bs(b64decode(sealed.ct))));
  }

  /** Extractable ONLY so wrapKey can export it; raw bytes never leave this module unsealed. */
  async generateItemKey(): Promise<RawKey> {
    return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  }

  /** GCM-wrap: export raw key bytes and seal them under the wrapping key.
   *  `aad` binds the wrapped key to its context (e.g. vault/item id) — see SECURITY-REVIEW M10. */
  async wrapKey(wrappingKey: RawKey, keyToWrap: RawKey, aad?: Uint8Array): Promise<Sealed> {
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', keyToWrap));
    try {
      return await this.seal(wrappingKey, raw, aad);
    } finally {
      raw.fill(0);
    }
  }

  async unwrapKey(wrappingKey: RawKey, wrapped: Sealed, aad?: Uint8Array): Promise<RawKey> {
    const raw = await this.open(wrappingKey, wrapped, aad);
    try {
      return await crypto.subtle.importKey('raw', bs(raw), { name: 'AES-GCM', length: 256 }, true, [
        'encrypt',
        'decrypt',
      ]);
    } finally {
      raw.fill(0);
    }
  }

  generateAccountKeyPair() {
    return hybrid.generateAccountKeyPair();
  }

  publicKeyMatchesPrivate(publicKeyB64: B64, privateKeyPkcs8B64: B64): Promise<boolean> {
    return hybrid.publicKeyMatchesPrivate(publicKeyB64, privateKeyPkcs8B64);
  }

  hybridSealTo(recipientPublicKeyB64: B64, plaintext: Uint8Array): Promise<B64> {
    return hybrid.hybridSealTo(recipientPublicKeyB64, plaintext);
  }

  hybridOpen(privateKeyPkcs8B64: B64, envelopeB64: B64): Promise<Uint8Array> {
    return hybrid.hybridOpen(privateKeyPkcs8B64, envelopeB64);
  }

  randomBytes(n: number): Uint8Array {
    const b = new Uint8Array(n);
    crypto.getRandomValues(b);
    return b;
  }

  zero(buf: Uint8Array): void {
    buf.fill(0);
  }
}

export const cryptoEngine = new WebCryptoEngine();

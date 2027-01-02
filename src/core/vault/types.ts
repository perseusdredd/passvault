/**
 * Vault store contract — the in-memory, lock-aware store that owns all decrypted
 * state. Lives in the background service worker ONLY. Implementations build against
 * the CryptoEngine (src/core/crypto) and the item model (src/core/models). This is
 * the stable seam the background RPC router and sync client integrate against.
 */
import type { Sealed, KdfParams, B64 } from '@core/crypto/types';
import type { VaultItem, ItemMeta, Vault } from '@core/models/item';
import type { LockState } from '@/lib/rpc';

/** Persisted, fully-encrypted account blob. The server/sync only ever sees this. */
export interface AccountBlob {
  v: 1;
  /** public KDF params needed to derive the account key from password+secretKey */
  kdf: KdfParams;
  /** verifier: a known plaintext sealed under the account key, to check unlock */
  unlockCheck: Sealed;
  vaults: Array<{ meta: Omit<Vault, 'wrappedKey'>; wrappedKey: Sealed }>;
  /** each item sealed under its own item key; item key wrapped under its vault key */
  items: Array<{ id: string; vaultId: string; wrappedItemKey: Sealed; data: Sealed; meta: SealedMeta }>;
  updatedAt: number;
  /** account RSA-OAEP public key (spki, base64url) for receiving shares; not secret */
  accountPublicKey?: string;
  /** matching private key (pkcs8) sealed under the account key, AAD 'pv:accountkey' */
  accountPrivateKey?: Sealed;
  /** email-alias provider API key sealed under the account key, AAD 'pv:aliaskey' */
  aliasApiKey?: Sealed;
}

/** A tiny unsealed index (non-secret meta) kept for fast listing without full decrypt.
 *  Titles/urls ARE sensitive, so this is itself sealed; the store decrypts it on unlock. */
export type SealedMeta = Sealed;

/** Abstraction over chrome.storage.local so the store is unit-testable in node. */
export interface BlobStorage {
  loadBlob(): Promise<AccountBlob | null>;
  saveBlob(blob: AccountBlob): Promise<void>;
  /** secret key lives in storage too (device-bound), base64url */
  loadSecretKey(): Promise<B64 | null>;
  saveSecretKey(sk: B64): Promise<void>;
  clear(): Promise<void>;
}

export interface ItemFilter {
  query?: string;
  vaultId?: string;
  tag?: string;
  type?: VaultItem['type'];
  includeTrashed?: boolean;
}

export interface VaultStore {
  /** create a brand-new account: generates secret key + default vault, persists. Returns the secret key to show once. */
  create(masterPassword: string): Promise<{ secretKey: B64 }>;
  /** derive key, load + decrypt index into memory. Returns false on wrong password. */
  unlock(masterPassword: string): Promise<boolean>;
  /** zero all keys and decrypted state from memory */
  lock(): void;
  /**
   * Re-check the master password against the stored unlockCheck without touching lock state,
   * in-memory keys or persisted data. Works locked or unlocked. Never logs/stores the password.
   */
  verifyPassword(password: string): Promise<boolean>;
  /** server login secret for this account (separate key branch), or null on a wrong password */
  authKey(password: string): Promise<{ authKey: B64; kdf: KdfParams } | null>;
  /** server login key for `password` under the given (server-side) KDF params; no password check */
  remoteAuthKey(password: string, kdf: KdfParams): Promise<B64 | null>;
  /** password changed on another device: re-wrap this unlocked vault under `remote`'s key so it merges; false = wrong password */
  followRemoteKey(newPassword: string, remote: AccountBlob): Promise<boolean>;
  /** new-device sign-in: replace an empty/absent local vault with the account's blob; stays locked; false = wrong password */
  adopt(remote: AccountBlob, secretKey: B64, password: string): Promise<boolean>;
  state(): { state: LockState; itemCount: number };

  listItems(filter?: ItemFilter): Promise<ItemMeta[]>;
  getItem(id: string): Promise<VaultItem | null>;
  /** saves everything but the files, which stay as stored */
  saveItem(item: VaultItem): Promise<{ id: string }>;
  /** change an item from its current state, atomically; false when it does not exist or fn returned null */
  updateItem(id: string, fn: (cur: VaultItem) => VaultItem | null, opts?: { noHistory?: boolean }): Promise<boolean>;
  deleteItem(id: string, hard?: boolean): Promise<void>;
  /** prior versions of an item (oldest first); index is passed to restoreVersion */
  listHistory(id: string): Promise<Array<{ at: number; index: number }>>;
  /** make history[index] the current content; the pre-restore state becomes a new history entry */
  restoreVersion(id: number | string, index: number): Promise<void>;
  /** Save many items with a single storage write; returns their ids in order. */
  saveItems(items: VaultItem[]): Promise<string[]>;
  /** Drop every previous version of one item; returns how many were dropped. */
  clearHistory(id: string): Promise<number>;
  revealSecret(id: string, fieldId: string): Promise<string | null>;

  /** re-key the account under a new master password; false when oldPassword is wrong. Throws if locked.
   *  `publish` runs before anything changes here; when it throws, the old password stays. */
  changeMasterPassword(
    oldPassword: string,
    newPassword: string,
    publish?: (next: AccountBlob, authKey: B64) => Promise<void>,
  ): Promise<boolean>;

  /** encrypted attachments (stored inside the sealed item) */
  addAttachment(itemId: string, a: { name: string; mime: string; dataB64: string }): Promise<string>;
  listAttachments(itemId: string): Promise<Array<{ id: string; name: string; mime: string; size: number }>>;
  getAttachment(itemId: string, attachmentId: string): Promise<{ dataB64: string; name: string; mime: string } | null>;
  removeAttachment(itemId: string, attachmentId: string): Promise<void>;

  listVaults(): Promise<Vault[]>;
  /** items whose URIs match an origin, for autofill */
  itemsForOrigin(origin: string): Promise<ItemMeta[]>;

  /** generate (once) and persist the account share keypair; idempotent. Requires unlocked. */
  ensureAccountKeyPair(): Promise<{ publicKeyB64: B64 }>;
  getAccountPublicKey(): Promise<B64 | null>;
  /** unsealed private key (pkcs8, base64url) — worker-only, never send over RPC */
  getAccountPrivateKeyPkcs8B64(): Promise<B64 | null>;

  /** generate (once) and persist the account share keypair; idempotent. Requires unlocked. */
  ensureAccountKeyPair(): Promise<{ publicKeyB64: B64 }>;
  getAccountPublicKey(): Promise<B64 | null>;
  /** unsealed private key (pkcs8, base64url) - worker-only, never send over RPC */
  getAccountPrivateKeyPkcs8B64(): Promise<B64 | null>;

  /** store (non-empty) or clear (null/'') the email-alias API key, sealed under the account key. Requires unlocked. */
  setAliasApiKey(key: string | null): Promise<void>;
  /** unsealed alias API key - worker-only, never send over RPC. Requires unlocked. */
  getAliasApiKey(): Promise<string | null>;

  /** export the full encrypted blob (for sync upload) */
  exportBlob(): Promise<AccountBlob | null>;
  /** merge a remote blob (sync download) — an item changed on both sides is merged, both versions stay in its history */
  /** resolves true when this vault now holds something `remote` lacks (so it is worth uploading) */
  importBlob(remote: AccountBlob): Promise<boolean>;
}

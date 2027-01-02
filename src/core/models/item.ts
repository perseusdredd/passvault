/**
 * Vault data model. These are the DECRYPTED shapes used in worker memory and UI.
 * On disk/wire each item is a `Sealed` blob; see src/core/vault for the store.
 */
import type { B64, Sealed } from '@core/crypto/types';

export type ItemType =
  | 'login' | 'password' | 'secureNote' | 'creditCard' | 'identity'
  | 'bankAccount' | 'apiCredential' | 'sshKey' | 'database' | 'license'
  | 'wirelessRouter' | 'medicalRecord' | 'passport' | 'driverLicense'
  | 'ssn' | 'emailAccount' | 'server' | 'document' | 'passkey';

export type FieldKind =
  | 'text' | 'password' | 'email' | 'url' | 'otp' | 'date' | 'monthYear'
  | 'phone' | 'number' | 'address' | 'file' | 'reference';

export interface Field {
  id: string;
  label: string;
  kind: FieldKind;
  value: string;       // for `file`/`otp` this is a reference/secret handle
  concealed?: boolean; // render masked
}

export interface Section {
  id: string;
  title?: string;
  fields: Field[];
}

export interface Uri {
  href: string;
  /** autofill match rule for this URI */
  match: 'host' | 'domain' | 'startsWith' | 'exact' | 'regex' | 'never';
}

export interface ItemMeta {
  id: string;
  type: ItemType;
  title: string;
  vaultId: string;
  tags: string[];
  favorite: boolean;
  archived: boolean;
  trashed: boolean;
  createdAt: number;
  updatedAt: number;
  /** icon hint / favicon origin */
  faviconUrl?: string;
  /** second line in lists: login username/email, card '•••• 1234', identity email ('' = none) */
  subtitle?: string;
  /** has a one-time password (TOTP); kept in the encrypted meta for the list's 2FA mark and 'has:2fa' */
  otp?: boolean;
}

/** Full decrypted item. `sections` holds all typed data; `uris` drives autofill. */
export interface VaultItem extends ItemMeta {
  uris: Uri[];
  sections: Section[];
  notes?: string;
  /** totp secret (otpauth URI) when present, surfaced for quick access */
  totp?: string;
  /** passkey payload when type === 'passkey' */
  passkey?: PasskeyRecord;
  /** encrypted file attachments (data rides inside the sealed item; never in ItemMeta) */
  attachments?: Array<{ id: string; name: string; mime: string; size: number; dataB64: string }>;
  /** previous versions for item history */
  history?: Array<{ at: number; snapshot: Sealed; /** that version's id in `lineage` */ v?: string }>;
  /** ids ("save time-random") of all versions up to and including this one, kept when the history is cleared: tells a sync whether two copies were changed apart */
  lineage?: string[];
  /** [this version, an earlier one]: saved without changing its content (next 2FA counter, history cleared), so it can stand in for it in a merge */
  sameAs?: [string, string];
}

export interface PasskeyRecord {
  credentialId: B64;
  rpId: string;
  userHandle: B64;
  userName: string;
  /** PKCS#8 private key, base64url. Protected at rest by the item's own encryption. */
  privateKey: B64;
  publicKey: B64;
  signCount: number;
  createdAt: number;
  /** registered with the "backup eligible" flag (imported ones): it must be repeated at every sign-in */
  backedUp?: boolean;
}

export interface Vault {
  id: string;
  name: string;
  /** vault key wrapped by the account key */
  wrappedKey: Sealed;
  color?: string;
}

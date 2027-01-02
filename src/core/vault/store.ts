/**
 * PassVaultStore — concrete VaultStore. Key hierarchy:
 *   accountKey (password + secret key) -> vaultKey (per vault) -> itemKey (per item).
 * Decrypted state (keys + item index) lives only between unlock() and lock().
 */
import { loginField } from '@core/models/login';
import { canonical } from './canonical';
import { foldSearch } from '@core/models/tag';
import { isHotp, parseOtpauth } from '@core/totp';
import { cryptoEngine } from '@core/crypto/engine';
import type { B64, KdfParams, RawKey, Sealed } from '@core/crypto/types';
import { b64encode } from '@core/crypto/b64';
import type { ItemMeta, Uri, Vault, VaultItem } from '@core/models/item';
import type { LockState } from '@/lib/rpc';
import { registrableDomain } from './psl';
import type { AccountBlob, BlobStorage, ItemFilter, VaultStore } from './types';

type BlobItem = AccountBlob['items'][number];
type BlobVault = AccountBlob['vaults'][number];
/** Authenticated deletion marker (proof is sealed under the account key, bound to id/ver/deletedAt). */
interface Tombstone {
  id: string;
  deletedAt: number;
  ver: number;
  proof: Sealed;
}
/** Blob as persisted by this store: AccountBlob plus tombstones (types.ts is owned elsewhere). */
type StoreBlob = AccountBlob & { tombstones?: Tombstone[] };
/** Decrypted index entry: item meta plus uris (origin matching), monotonic ver and data hash (sealed in meta). */
type IndexEntry = ItemMeta & { uris: Uri[]; ver: number; dataHash: string };

/** Writes collected on a copy of the blob: stored first, adopted after, so a failed write leaves memory as it was. */
interface Draft { blob: StoreBlob; idx: Map<string, IndexEntry> }

export interface StoreOptions {
  /** override KDF params factory (tests use cheap PBKDF2) */
  newKdf?: () => KdfParams;
  /** max prior versions retained per item */
  maxHistory?: number;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const UNLOCK_PLAINTEXT = enc.encode('passvault:unlock-check:v1');
const MAX_HISTORY_DEFAULT = 50;
/** accepted forward clock skew for remote updatedAt */
const MAX_LINEAGE = 200;
const MAX_SKEW_MS = 5 * 60 * 1000;
const TOMB_PLAINTEXT = enc.encode('passvault:tombstone:v1');

/** unlockCheck AAD binds the KDF params, so a swapped/downgraded kdf fails unlock. */
const unlockAad = (k: KdfParams) =>
  enc.encode(`pv:unlock:${k.algo}:${k.salt}:${k.memoryKiB ?? ''}:${k.iterations}:${k.parallelism ?? ''}:${k.keyLen}`);
const ACCOUNT_KEY_AAD = enc.encode('pv:accountkey');
const ALIAS_KEY_AAD = enc.encode('pv:aliaskey');
const KEYPAIR_INTEGRITY_ERROR = 'account keypair integrity check failed';
const wrapVaultAad = (vaultId: string) => enc.encode(`pv:wrap:vault:${vaultId}`);
const wrapItemAad = (vaultId: string, itemId: string) => enc.encode(`pv:wrap:item:${vaultId}:${itemId}`);
const tombAad = (t: { id: string; ver: number; deletedAt: number }) =>
  enc.encode(`pv:tomb:${t.id}:${t.ver}:${t.deletedAt}`);

async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  let h = '';
  for (const b of d) h += b.toString(16).padStart(2, '0');
  return h;
}

/** decoded byte length of a base64 / base64url string (padding optional) */
export function b64DecodedLength(s: string): number {
  const t = s.replace(/=+$/, '');
  return Math.floor((t.length * 3) / 4);
}

/**
 * Id of a version. The save time alone is not enough: two devices that build on the same version can get the same one.
 * Copies last saved by an app version without ids are known by their save time.
 */
const versionId = (at: number): string => `${at}-${b64encode(crypto.getRandomValues(new Uint8Array(6)))}`;
const timeOf = (v: string): number => parseFloat(v);
const ownId = (i: VaultItem): string => {
  const last = i.lineage?.at(-1);
  return typeof last === 'string' && timeOf(last) === i.updatedAt ? last : String(i.updatedAt);
};
const histId = (h: NonNullable<VaultItem['history']>[number]): string => h.v ?? String(h.at);
const byTime = (a: string, b: string): number => timeOf(a) - timeOf(b) || (a < b ? -1 : a > b ? 1 : 0);

/** Every earlier version this copy grew out of, oldest first. */
function lineageOf(i: VaultItem): string[] {
  const own = ownId(i);
  return [...new Set([...(i.lineage ?? []).map(String), ...(i.history ?? []).map(histId)])].filter((v) => v !== own).sort(byTime);
}

/** Two devices changed the item without seeing each other's change: neither copy grew out of the other. */
function diverged(a: VaultItem, b: VaultItem, maxHistory: number): boolean {
  if (ownId(a) === ownId(b)) return false;
  const knows = (x: VaultItem, y: VaultItem) => {
    const l = lineageOf(x);
    // no record at all (history cleared by an older app version), or older than a list that was cut off: assume an ancestor
    return l.length === 0 || l.includes(ownId(y)) || l.includes(String(y.updatedAt)) || (l.length >= maxHistory && y.updatedAt < timeOf(l[0]!));
  };
  return !knows(a, b) && !knows(b, a);
}

const MERGE_KEYS = ['type', 'title', 'tags', 'favorite', 'archived', 'uris', 'sections', 'notes', 'totp', 'passkey', 'faviconUrl'] as const;
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/** Three-way merge of a list: `win` in its order, with what only `lose` added, changed or removed since `base`. */
function mergeList<T>(win: T[], lose: T[], base: T[], key: (t: T) => string): T[] {
  const index = (list: T[]) => new Map(list.map((t) => [key(t), t]));
  const [w, l, b] = [index(win), index(lose), index(base)];
  return [
    ...win.flatMap((t) => (b.has(key(t)) && same(t, b.get(key(t))) ? (l.has(key(t)) ? [l.get(key(t))!] : []) : [t])),
    ...lose.filter((t) => !w.has(key(t)) && !b.has(key(t))),
  ];
}

/** `win` plus whatever only `lose` changed since `base`, their last common version. What both changed stays as in `win`. */
function mergeCopies(win: VaultItem, lose: VaultItem, base: VaultItem | null): VaultItem {
  const out: VaultItem = { ...win };
  if (base) {
    for (const k of MERGE_KEYS) {
      if (same(win[k], base[k]) && !same(lose[k], base[k])) {
        if (lose[k] === undefined) delete out[k];
        else Object.assign(out, { [k]: lose[k] });
      }
    }
    // both changed the same part: put the two changes together
    const both = (k: (typeof MERGE_KEYS)[number]) => !same(win[k], base[k]) && !same(lose[k], base[k]);
    if (both('tags')) out.tags = mergeList(win.tags, lose.tags, base.tags, (x) => x);
    if (both('uris')) out.uris = mergeList(win.uris, lose.uris, base.uris, (u) => u.href);
    if (both('sections')) {
      // within one section too: one changed the username, the other the password or added a field
      out.sections = mergeList(win.sections, lose.sections, base.sections, (s) => s.id).map((s) => {
        const [l, b] = [lose, base].map((i) => i.sections.find((x) => x.id === s.id));
        return l && b && win.sections.includes(s) ? { ...s, fields: mergeList(s.fields, l.fields, b.fields, (f) => f.id) } : s;
      });
    }
  }
  // history holds no files, so a removal cannot be told from an addition: keep them all
  const ids = new Set((win.attachments ?? []).map((a) => a.id));
  const files = [...(win.attachments ?? []), ...(lose.attachments ?? []).filter((a) => !ids.has(a.id))];
  if (files.length) out.attachments = files;
  return keepCounters(out, lose);
}

/** A counter-based 2FA code works once: for the same secret, the item never goes back behind `other`'s counter. */
function keepCounters(item: VaultItem, other: VaultItem): VaultItem {
  const cur = itemOtp(other);
  if (!cur || !isHotp(cur)) return item;
  const ahead = (v: string): string => {
    if (!isHotp(v)) return v;
    try {
      const [a, b] = [parseOtpauth(v), parseOtpauth(cur)];
      return a.secret === b.secret && b.counter > a.counter ? cur : v;
    } catch { return v; }
  };
  return {
    ...item,
    ...(item.totp ? { totp: ahead(item.totp) } : {}),
    sections: item.sections.map((s) => ({ ...s, fields: s.fields.map((f) => ({ ...f, value: ahead(f.value) })) })),
  };
}

const jsonBytes =(v: unknown): Uint8Array => enc.encode(JSON.stringify(v));
const parseBytes = <T>(b: Uint8Array): T => JSON.parse(dec.decode(b)) as T;
const itemAad = (id: string) => enc.encode(`pv:item:${id}`);
const metaAad = (id: string) => enc.encode(`pv:meta:${id}`);
const histAad = (id: string) => enc.encode(`pv:hist:${id}`);

function toMeta(i: ItemMeta): ItemMeta {
  const m: ItemMeta = {
    id: i.id,
    type: i.type,
    title: i.title,
    vaultId: i.vaultId,
    tags: [...i.tags],
    favorite: i.favorite,
    archived: i.archived,
    trashed: i.trashed,
    createdAt: i.createdAt,
    updatedAt: i.updatedAt,
  };
  if (i.faviconUrl !== undefined) m.faviconUrl = i.faviconUrl;
  if (typeof i.subtitle === 'string') m.subtitle = i.subtitle;
  if (typeof i.otp === 'boolean') m.otp = i.otp;
  return m;
}

/** Whether an item carries a one-time password (its TOTP slot or an OTP field). */
export function itemHasOtp(it: Pick<VaultItem, 'totp' | 'sections'>): boolean {
  return itemOtp(it) !== undefined;
}

/** The item's 2FA secret: `totp`, else its first filled one-time-password field. */
export function itemOtp(it: Pick<VaultItem, 'totp' | 'sections'>): string | undefined {
  return it.totp?.trim() ? it.totp : it.sections.flatMap((s) => s.fields).find((f) => f.kind === 'otp' && f.value.trim() !== '')?.value;
}

/** List subtitle of an item (kept in the encrypted meta next to the title). */
export function itemSubtitle(it: Pick<VaultItem, 'type' | 'sections'>): string {
  const fields = it.sections.flatMap((s) => s.fields);
  const text = (v: string | undefined) => (v ?? '').trim().slice(0, 120);
  if (it.type === 'login') return text(loginField(it, 'username')?.value);
  if (it.type === 'creditCard') {
    const n = fields.find((x) => x.id === 'number' || /^(card )?number$/i.test(x.label.trim()));
    const digits = (n?.value ?? '').replace(/\D/g, '');
    return digits.length >= 4 ? `•••• ${digits.slice(-4)}` : '';
  }
  if (it.type === 'identity') return text(fields.find((x) => x.kind === 'email')?.value);
  if (it.type === 'bankAccount') {
    const n = fields.find((x) => x.id === 'iban' || /^(iban|account number)$/i.test(x.label.trim()));
    const chars = (n?.value ?? '').replace(/[^A-Za-z0-9]/g, '');
    return chars.length >= 4 ? `•••• ${chars.slice(-4).toUpperCase()}` : '';
  }
  return '';
}

// ---------- origin matching ----------

function parseUrl(s: string): URL | null {
  const t = s.trim();
  if (!t) return null;
  try {
    return new URL(t.includes('://') ? t : `https://${t}`);
  } catch {
    return null;
  }
}

/** Registrable domain via the Public Suffix List (private suffixes included). */
export function baseDomain(host: string): string {
  return registrableDomain(host);
}

const trimSlash = (s: string) => s.replace(/\/+$/, '');

const isLoopback = (host: string) => {
  const h = host.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
};

function effPort(u: URL): string {
  if (u.port) return u.port;
  return u.protocol === 'https:' ? '443' : u.protocol === 'http:' ? '80' : '';
}

/** scheme + port gate for host/domain modes (H3). */
function schemePortOk(u: URL, o: URL): boolean {
  if (o.protocol !== 'https:' && o.protocol !== 'http:') return false;
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  // http origin only for loopback, or when the saved URI is itself explicitly http (scheme must then be equal)
  if (!isLoopback(o.hostname) && o.protocol !== u.protocol) return false;
  return effPort(u) === effPort(o);
}

/** `origin`: the page's address; the startsWith and exact modes look at its path, the others only at its origin. */
export function uriMatchesOrigin(uri: Uri, origin: string): boolean {
  if (uri.match === 'never') return false;
  const o = parseUrl(origin);
  if (!o) return false;
  switch (uri.match) {
    case 'host': {
      const u = parseUrl(uri.href);
      return !!u && schemePortOk(u, o) && u.hostname.toLowerCase() === o.hostname.toLowerCase();
    }
    case 'domain': {
      const u = parseUrl(uri.href);
      return !!u && schemePortOk(u, o) && baseDomain(u.hostname) === baseDomain(o.hostname);
    }
    case 'startsWith': {
      const u = parseUrl(uri.href);
      if (!u || u.origin !== o.origin) return false;
      const up = trimSlash(u.pathname);
      const op = trimSlash(o.pathname);
      return up === '' || op === up || op.startsWith(`${up}/`);
    }
    case 'exact': {
      const u = parseUrl(uri.href);
      const at = (x: URL) => x.origin + trimSlash(x.pathname);
      // a query counts only when the saved address has one; login pages add their own (?next=...)
      return !!u && at(u) === at(o) && (!u.search || u.search === o.search);
    }
    case 'regex': {
      if (uri.href.length > 500 || regexLooksUnsafe(uri.href)) return false;
      try {
        return new RegExp(`^(?:${uri.href})$`).test(o.origin);
      } catch {
        return false;
      }
    }
    default:
      return false;
  }
}

/**
 * The regex runs against a page-chosen origin, so a pattern that can backtrack exponentially
 * (nested repetition like (a+)+, repeated alternation like (a|a)*, backreferences) would freeze
 * the background. Such patterns never match; use the domain / host modes instead.
 */
export function regexLooksUnsafe(src: string): boolean {
  const risky: boolean[] = []; // per open group: holds a quantifier or alternation
  let closedRisky = false; // the token just before is a risky group
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') {
      if (/[1-9k]/.test(src[i + 1] ?? '')) return true;
      i++;
    } else if (c === '[') {
      i++;
      if (src[i] === '^') i++;
      if (src[i] === ']') i++;
      while (i < src.length && src[i] !== ']') i += src[i] === '\\' ? 2 : 1;
    } else if (c === '(') {
      risky.push(false);
    } else if (c === ')') {
      const r = risky.pop() ?? false;
      if (r && risky.length) risky[risky.length - 1] = true;
      closedRisky = r;
      continue;
    } else if (c === '*' || c === '+' || c === '{') {
      if (closedRisky) return true;
      if (risky.length) risky[risky.length - 1] = true;
    } else if (c === '|') {
      if (risky.length) risky[risky.length - 1] = true;
    }
    closedRisky = false;
  }
  return false;
}

/** FQDN form (example.com.) is the same site; without this it slipped past the never-fill list. */
const hostOf = (s: string): string | undefined => parseUrl(s)?.hostname.toLowerCase().replace(/\.$/, '');

/** Origin is on the never-fill list: an entry matches its own host and every subdomain. */
export function siteNeverFill(origin: string, sites: readonly string[]): boolean {
  const host = hostOf(origin);
  if (!host) return false;
  return sites.some((s) => {
    const h = hostOf(s);
    return !!h && (host === h || host.endsWith(`.${h}`));
  });
}

// ---------- store ----------

export class PassVaultStore implements VaultStore {
  private readonly storage: BlobStorage;
  private readonly newKdf: () => KdfParams;
  private readonly maxHistory: number;

  private loaded = false;
  private blob: StoreBlob | null = null;
  private accountKey: RawKey | null = null;
  private vaultKeys = new Map<string, RawKey>();
  private index = new Map<string, IndexEntry>();
  private unlocked = false;
  private chain: Promise<unknown> = Promise.resolve();
  /** bumped by lock(); async steps abort their commit when it changed */
  private gen = 0;
  private warnings: string[] = [];
  /** set when the stored account public key does not match its sealed private key (H-A2) */
  private keyPairBad = false;

  constructor(storage: BlobStorage, opts: StoreOptions = {}) {
    this.storage = storage;
    this.newKdf = opts.newKdf ?? (() => cryptoEngine.newKdfParams());
    this.maxHistory = opts.maxHistory ?? MAX_HISTORY_DEFAULT;
  }

  /** Load the persisted blob so the sync `state()` is accurate. Call once on worker start. */
  async init(): Promise<void> {
    this.blob = await this.storage.loadBlob();
    this.loaded = true;
  }

  /** Integrity warnings from the last unlock/importBlob (items skipped or rejected). Never contains secrets. */
  integrityWarnings(): string[] {
    return [...this.warnings];
  }

  /** serialize mutating operations */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) await this.init();
  }

  private requireUnlocked(): RawKey {
    if (!this.unlocked || !this.accountKey || !this.blob) throw new Error('vault is locked');
    return this.accountKey;
  }

  /** throw if lock() ran since `g` was captured */
  private assertGen(g: number): void {
    if (g !== this.gen) throw new Error('vault is locked');
  }

  private vaultKey(id: string): RawKey {
    const k = this.vaultKeys.get(id);
    if (!k) throw new Error('unknown vault');
    return k;
  }

  private defaultVaultId(): string {
    const first = this.blob?.vaults[0];
    if (!first) throw new Error('no vault');
    return first.meta.id;
  }

  private draft(): Draft {
    const blob = this.blob;
    if (!blob) throw new Error('vault is locked');
    const copy: StoreBlob = { ...blob, vaults: [...blob.vaults], items: [...blob.items] };
    if (blob.tombstones) copy.tombstones = [...blob.tombstones];
    return { blob: copy, idx: new Map() };
  }

  private async commit(d: Draft, g: number): Promise<void> {
    this.assertGen(g); // lock() ran meanwhile: store nothing, and do not repopulate the in-memory index
    await this.storage.saveBlob(d.blob);
    this.blob = d.blob;
    if (g === this.gen) for (const [id, e] of d.idx) this.index.set(id, e);
  }

  /** seal a JSON value and zero the plaintext bytes afterwards */
  private async sealJson(key: RawKey, v: unknown, aad: Uint8Array): Promise<Sealed> {
    const bytes = jsonBytes(v);
    try {
      return await cryptoEngine.seal(key, bytes, aad);
    } finally {
      cryptoEngine.zero(bytes);
    }
  }

  // ---------- lifecycle ----------

  create(masterPassword: string): Promise<{ secretKey: B64 }> {
    const g = this.gen;
    return this.exclusive(async () => {
      await this.ensureLoaded();
      if (this.blob) throw new Error('account already exists');
      const secretKey = cryptoEngine.generateSecretKey();
      const kdf = this.newKdf();
      const accountKey = await cryptoEngine.deriveAccountKey(masterPassword, secretKey, kdf);
      const vaultKey = await cryptoEngine.generateItemKey();
      const vaultId = crypto.randomUUID();
      const wrappedKey = await cryptoEngine.wrapKey(accountKey, vaultKey, wrapVaultAad(vaultId));
      const unlockCheck = await cryptoEngine.seal(accountKey, UNLOCK_PLAINTEXT, unlockAad(kdf));
      const blob: StoreBlob = {
        v: 1,
        kdf,
        unlockCheck,
        vaults: [{ meta: { id: vaultId, name: 'Personal' }, wrappedKey }],
        items: [],
        updatedAt: Date.now(),
      };
      await this.storage.saveSecretKey(secretKey);
      await this.storage.saveBlob(blob);
      this.blob = blob;
      // lock() during creation: the account exists, but stay locked
      if (g === this.gen) {
        this.accountKey = accountKey;
        this.vaultKeys = new Map([[vaultId, vaultKey]]);
        this.index = new Map();
        this.unlocked = true;
      }
      return { secretKey };
    });
  }

  unlock(masterPassword: string): Promise<boolean> {
    const g = this.gen;
    return this.exclusive(async () => {
      if (g !== this.gen) return false;
      await this.ensureLoaded();
      const blob: StoreBlob | null = await this.storage.loadBlob();
      const sk = await this.storage.loadSecretKey();
      if (!blob || !sk) return false;
      if (g !== this.gen) return false;
      this.blob = blob;
      const accountKey = await this.openWith(masterPassword, sk, blob);
      if (!accountKey || g !== this.gen) return false;
      const warnings: string[] = [];
      const vaultKeys = new Map<string, RawKey>();
      for (const v of blob.vaults) {
        vaultKeys.set(v.meta.id, await cryptoEngine.unwrapKey(accountKey, v.wrappedKey, wrapVaultAad(v.meta.id)));
      }
      const index = new Map<string, IndexEntry>();
      for (const it of blob.items) {
        const vk = vaultKeys.get(it.vaultId);
        if (!vk) {
          warnings.push(`item ${it.id}: unknown vault`);
          continue;
        }
        try {
          const e = await this.openMeta(vk, it);
          index.set(it.id, { ...e, ver: Number.isInteger(e.ver) ? e.ver : 0, dataHash: e.dataHash ?? '' });
        } catch {
          // undecryptable entry (corrupt/foreign): skip rather than lock the user out, but surface it
          warnings.push(`item ${it.id}: failed to decrypt`);
        }
      }
      // H-A2: stored public key must belong to the sealed private key; otherwise flag it (keypair use refused)
      let keyPairBad = false;
      if (blob.accountPrivateKey && blob.accountPublicKey) {
        try {
          keyPairBad = !(await this.keyPairMatches(accountKey, blob.accountPrivateKey, blob.accountPublicKey));
        } catch {
          keyPairBad = true;
        }
        if (keyPairBad) warnings.push('account keypair: public key does not match private key');
      }
      // lock() ran while we were deriving/decrypting: do not commit
      if (g !== this.gen) return false;
      this.clearMemory();
      this.keyPairBad = keyPairBad;
      this.accountKey = accountKey;
      this.vaultKeys = vaultKeys;
      this.index = index;
      this.warnings = warnings;
      this.unlocked = true;
      return true;
    });
  }

  /** Side-effect-free master-password check (locked or unlocked): derive (non-extractable CryptoKey, nothing to zero), open unlockCheck; the opened check bytes are zeroed. */
  verifyPassword(password: string): Promise<boolean> {
    return this.exclusive(async () => {
      try {
        const blob: StoreBlob | null = await this.storage.loadBlob();
        const sk = await this.storage.loadSecretKey();
        if (!blob || !sk) return false;
        const key = await cryptoEngine.deriveAccountKey(password, sk, blob.kdf);
        const check = await cryptoEngine.open(key, blob.unlockCheck, unlockAad(blob.kdf));
        const ok = check.length === UNLOCK_PLAINTEXT.length && check.every((b, i) => b === UNLOCK_PLAINTEXT[i]);
        cryptoEngine.zero(check);
        return ok;
      } catch {
        return false;
      }
    });
  }

  /** Server login secret for this vault's account, or null on a wrong password. */
  authKey(password: string): Promise<{ authKey: B64; kdf: KdfParams } | null> {
    return this.exclusive(async () => {
      const blob: StoreBlob | null = await this.storage.loadBlob();
      const sk = await this.storage.loadSecretKey();
      if (!blob || !sk) return null;
      try {
        const key = await cryptoEngine.deriveAccountKey(password, sk, blob.kdf);
        cryptoEngine.zero(await cryptoEngine.open(key, blob.unlockCheck, unlockAad(blob.kdf)));
      } catch {
        return null;
      }
      return { authKey: await cryptoEngine.deriveAuthKey(password, sk, blob.kdf), kdf: blob.kdf };
    });
  }

  /** Server login key for `password` under another device's KDF params (after a password change there). */
  remoteAuthKey(password: string, kdf: KdfParams): Promise<B64 | null> {
    return this.exclusive(async () => {
      const sk = await this.storage.loadSecretKey();
      return sk ? cryptoEngine.deriveAuthKey(password, sk, kdf) : null;
    });
  }

  /**
   * Sign-in on a new device: take the account's blob from the server plus the user's Secret Key.
   * Refuses when this device already holds items (never silently replaces a vault). Stays locked.
   * Returns false, changing nothing, when `password` does not open `remote`.
   */
  adopt(remote: AccountBlob, secretKey: B64, password: string): Promise<boolean> {
    return this.exclusive(async () => {
      await this.ensureLoaded();
      if (this.blob && this.blob.items.length > 0) throw new Error('local vault not empty');
      if (remote.v !== 1 || !remote.kdf || !remote.unlockCheck) throw new Error('unsupported blob version');
      if (!(await this.openWith(password, secretKey, remote))) return false;
      this.gen++;
      this.clearMemory();
      await this.storage.saveSecretKey(secretKey);
      await this.storage.saveBlob(remote as StoreBlob);
      this.blob = remote as StoreBlob;
      return true;
    });
  }

  /** The account key for `password`, or null when it does not open `blob`. */
  private async openWith(password: string, sk: B64, blob: AccountBlob): Promise<RawKey | null> {
    try {
      const key = await cryptoEngine.deriveAccountKey(password, sk, blob.kdf);
      const check = await cryptoEngine.open(key, blob.unlockCheck, unlockAad(blob.kdf));
      const ok = check.length === UNLOCK_PLAINTEXT.length && check.every((b, i) => b === UNLOCK_PLAINTEXT[i]);
      cryptoEngine.zero(check);
      return ok ? key : null;
    } catch {
      return null;
    }
  }

  /**
   * Change the master password. Same secret key, fresh KDF params, new account key.
   * Re-wraps every vault key and tombstone proof, re-seals unlockCheck, persists, then swaps
   * the in-memory account key. Returns false when oldPassword is wrong.
   * `publish` gets the re-keyed vault and its server login before anything changes here; when it throws, nothing does.
   */
  changeMasterPassword(
    oldPassword: string,
    newPassword: string,
    publish?: (next: AccountBlob, authKey: B64) => Promise<void>,
  ): Promise<boolean> {
    return this.exclusive(async () => {
      this.requireUnlocked();
      const g = this.gen;
      const blob = this.blob;
      if (!blob) throw new Error('vault is locked');
      const sk = await this.storage.loadSecretKey();
      if (!sk) throw new Error('vault is locked');
      this.assertGen(g);

      const oldKey = await this.openWith(oldPassword, sk, blob);
      if (!oldKey) return false;
      this.assertGen(g);

      const kdf = this.newKdf();
      const newKey = await cryptoEngine.deriveAccountKey(newPassword, sk, kdf);
      const unlockCheck = await cryptoEngine.seal(newKey, UNLOCK_PLAINTEXT, unlockAad(kdf));
      const next = await this.rewrap(blob, oldKey, newKey, kdf, unlockCheck, g);
      // once the server has the new key this device must follow, also when the vault got locked meanwhile
      if (publish) await publish(next, await cryptoEngine.deriveAuthKey(newPassword, sk, kdf));
      await this.storage.saveBlob(next);
      this.blob = next;
      if (g === this.gen) this.accountKey = newKey;
      return true;
    });
  }

  /**
   * Another device changed the master password: re-wrap this (unlocked) vault under the server copy's
   * KDF params and account key, so the normal merge (importBlob) accepts it and nothing local is lost.
   * Returns false, changing nothing, when `newPassword` does not open `remote`.
   */
  followRemoteKey(newPassword: string, remote: AccountBlob): Promise<boolean> {
    return this.exclusive(async () => {
      const oldKey = this.requireUnlocked();
      const g = this.gen;
      const blob = this.blob;
      if (!blob) throw new Error('vault is locked');
      if (remote.v !== 1 || !remote.kdf || !remote.unlockCheck) throw new Error('unsupported blob version');
      const sk = await this.storage.loadSecretKey();
      if (!sk) throw new Error('vault is locked');
      const newKey = await this.openWith(newPassword, sk, remote);
      if (!newKey) return false;
      this.assertGen(g);
      const next = await this.rewrap(blob, oldKey, newKey, remote.kdf, remote.unlockCheck, g);
      await this.storage.saveBlob(next);
      this.blob = next;
      if (g === this.gen) this.accountKey = newKey;
      return true;
    });
  }

  /** Copy of `blob` with every key and proof sealed under the account key moved from oldKey to newKey. */
  private async rewrap(blob: StoreBlob, oldKey: RawKey, newKey: RawKey, kdf: StoreBlob['kdf'], unlockCheck: StoreBlob['unlockCheck'], g: number): Promise<StoreBlob> {
    const vaults: BlobVault[] = [];
    for (const v of blob.vaults) {
      const vk = await cryptoEngine.unwrapKey(oldKey, v.wrappedKey, wrapVaultAad(v.meta.id));
      vaults.push({ meta: v.meta, wrappedKey: await cryptoEngine.wrapKey(newKey, vk, wrapVaultAad(v.meta.id)) });
    }
    // tombstone proofs are sealed under the account key: re-seal so they stay verifiable
    const tombstones: Tombstone[] = [];
    for (const t of blob.tombstones ?? []) {
      tombstones.push({ ...t, proof: await cryptoEngine.seal(newKey, TOMB_PLAINTEXT, tombAad(t)) });
    }
    this.assertGen(g);

    const next: StoreBlob = { ...blob, kdf, unlockCheck, vaults, updatedAt: Date.now() };
    if (blob.accountPrivateKey) {
      const pk = await cryptoEngine.open(oldKey, blob.accountPrivateKey, ACCOUNT_KEY_AAD);
      try {
        next.accountPrivateKey = await cryptoEngine.seal(newKey, pk, ACCOUNT_KEY_AAD);
      } finally {
        cryptoEngine.zero(pk);
      }
      this.assertGen(g);
    }
    if (blob.aliasApiKey) {
      const ak = await cryptoEngine.open(oldKey, blob.aliasApiKey, ALIAS_KEY_AAD);
      try {
        next.aliasApiKey = await cryptoEngine.seal(newKey, ak, ALIAS_KEY_AAD);
      } finally {
        cryptoEngine.zero(ak);
      }
      this.assertGen(g);
    }
    if (blob.tombstones) next.tombstones = tombstones;
    return next;
  }

  // ---------- account share keypair ----------

  ensureAccountKeyPair(): Promise<{ publicKeyB64: B64 }> {
    return this.exclusive(async () => {
      const accountKey = this.requireUnlocked();
      const g = this.gen;
      const blob = this.blob;
      if (!blob) throw new Error('vault is locked');
      if (this.keyPairBad) throw new Error(KEYPAIR_INTEGRITY_ERROR);
      if (blob.accountPublicKey && blob.accountPrivateKey) {
        if (!(await this.keyPairMatches(accountKey, blob.accountPrivateKey, blob.accountPublicKey))) {
          this.assertGen(g);
          this.keyPairBad = true;
          throw new Error(KEYPAIR_INTEGRITY_ERROR);
        }
        this.assertGen(g);
        return { publicKeyB64: blob.accountPublicKey };
      }
      const kp = await cryptoEngine.generateAccountKeyPair();
      const pkBytes = enc.encode(kp.privateKeyPkcs8B64);
      let sealed: Sealed;
      try {
        sealed = await cryptoEngine.seal(accountKey, pkBytes, ACCOUNT_KEY_AAD);
      } finally {
        cryptoEngine.zero(pkBytes);
      }
      this.assertGen(g);
      const d = this.draft();
      d.blob.accountPublicKey = kp.publicKeyB64;
      d.blob.accountPrivateKey = sealed;
      d.blob.updatedAt = Date.now();
      await this.commit(d, g);
      return { publicKeyB64: kp.publicKeyB64 };
    });
  }

  /** true iff the sealed private key opens under accountKey and its public half equals `pub`. */
  private async keyPairMatches(accountKey: RawKey, sealedPriv: Sealed, pub: string): Promise<boolean> {
    const bytes = await cryptoEngine.open(accountKey, sealedPriv, ACCOUNT_KEY_AAD);
    try {
      return await cryptoEngine.publicKeyMatchesPrivate(pub, dec.decode(bytes));
    } finally {
      cryptoEngine.zero(bytes);
    }
  }

  async getAccountPublicKey(): Promise<B64 | null> {
    this.requireUnlocked();
    if (this.keyPairBad) throw new Error(KEYPAIR_INTEGRITY_ERROR);
    return this.blob?.accountPublicKey ?? null;
  }

  async getAccountPrivateKeyPkcs8B64(): Promise<B64 | null> {
    const accountKey = this.requireUnlocked();
    if (this.keyPairBad) throw new Error(KEYPAIR_INTEGRITY_ERROR);
    const g = this.gen;
    const sealed = this.blob?.accountPrivateKey;
    if (!sealed) return null;
    const bytes = await cryptoEngine.open(accountKey, sealed, ACCOUNT_KEY_AAD);
    try {
      this.assertGen(g);
      return dec.decode(bytes);
    } finally {
      cryptoEngine.zero(bytes);
    }
  }

  // ---------- email alias API key ----------
  // shortcut: device-local; importBlob does not adopt a remote key. Add merge when users ask for it.

  setAliasApiKey(key: string | null): Promise<void> {
    return this.exclusive(async () => {
      const accountKey = this.requireUnlocked();
      const g = this.gen;
      const d = this.draft();
      if (!key) {
        delete d.blob.aliasApiKey;
      } else {
        const bytes = enc.encode(key);
        try {
          d.blob.aliasApiKey = await cryptoEngine.seal(accountKey, bytes, ALIAS_KEY_AAD);
        } finally {
          cryptoEngine.zero(bytes);
        }
      }
      d.blob.updatedAt = Date.now();
      await this.commit(d, g);
    });
  }

  async getAliasApiKey(): Promise<string | null> {
    const accountKey = this.requireUnlocked();
    const g = this.gen;
    const sealed = this.blob?.aliasApiKey;
    if (!sealed) return null;
    const bytes = await cryptoEngine.open(accountKey, sealed, ALIAS_KEY_AAD);
    try {
      this.assertGen(g);
      return dec.decode(bytes);
    } finally {
      cryptoEngine.zero(bytes);
    }
  }

  // ---------- attachments ----------

  /** read-modify-write of an item's attachments, atomic under the store mutex (M2). */
  private mutateAttachments(
    itemId: string,
    fn: (list: NonNullable<VaultItem['attachments']>) => NonNullable<VaultItem['attachments']>,
  ): Promise<void> {
    return this.updateItem(itemId, (item) => {
      const attachments = fn([...(item.attachments ?? [])]);
      const next: VaultItem = { ...item };
      if (attachments.length) next.attachments = attachments;
      else delete next.attachments;
      return next;
    }).then((ok) => { if (!ok) throw new Error('item not found'); });
  }

  async addAttachment(itemId: string, a: { name: string; mime: string; dataB64: string }): Promise<string> {
    const id = crypto.randomUUID();
    const size = b64DecodedLength(a.dataB64);
    await this.mutateAttachments(itemId, (l) => [...l, { id, name: a.name, mime: a.mime, size, dataB64: a.dataB64 }]);
    return id;
  }

  async listAttachments(itemId: string): Promise<Array<{ id: string; name: string; mime: string; size: number }>> {
    const item = await this.getItem(itemId);
    return (item?.attachments ?? []).map(({ id, name, mime, size }) => ({ id, name, mime, size }));
  }

  async getAttachment(
    itemId: string,
    attachmentId: string,
  ): Promise<{ dataB64: string; name: string; mime: string } | null> {
    const a = (await this.getItem(itemId))?.attachments?.find((x) => x.id === attachmentId);
    return a ? { dataB64: a.dataB64, name: a.name, mime: a.mime } : null;
  }

  async removeAttachment(itemId: string, attachmentId: string): Promise<void> {
    await this.mutateAttachments(itemId, (l) => l.filter((x) => x.id !== attachmentId));
  }

  private clearMemory(): void {
    this.accountKey = null;
    this.vaultKeys.clear();
    this.index.clear();
    this.unlocked = false;
  }

  lock(): void {
    // invalidate every in-flight async step, then drop all key references so they are GC'd.
    this.gen++;
    this.clearMemory();
  }

  state(): { state: LockState; itemCount: number } {
    if (!this.blob) return { state: 'uninitialized', itemCount: 0 };
    if (!this.unlocked) return { state: 'locked', itemCount: this.blob.items.length };
    let n = 0;
    for (const e of this.index.values()) if (!e.trashed) n++;
    return { state: 'unlocked', itemCount: n };
  }

  // ---------- sealing helpers ----------

  private async openMeta(vk: RawKey, it: BlobItem): Promise<IndexEntry> {
    const bytes = await cryptoEngine.open(vk, it.meta, metaAad(it.id));
    try {
      return parseBytes<IndexEntry>(bytes);
    } finally {
      cryptoEngine.zero(bytes);
    }
  }

  private async openItem(it: BlobItem): Promise<VaultItem> {
    const vk = this.vaultKey(it.vaultId);
    const ik = await cryptoEngine.unwrapKey(vk, it.wrappedItemKey, wrapItemAad(it.vaultId, it.id));
    const bytes = await cryptoEngine.open(ik, it.data, itemAad(it.id));
    try {
      return parseBytes<VaultItem>(bytes);
    } finally {
      cryptoEngine.zero(bytes);
    }
  }

  private findBlobItem(id: string): BlobItem | undefined {
    return this.blob?.items.find((i) => i.id === id);
  }

  // ---------- items ----------

  async listItems(filter: ItemFilter = {}): Promise<ItemMeta[]> {
    this.requireUnlocked();
    const q = filter.query?.trim() ? foldSearch(filter.query.trim()) : undefined;
    await this.backfillSubtitles();
    const out: ItemMeta[] = [];
    for (const e of this.index.values()) {
      if (e.trashed && !filter.includeTrashed) continue;
      if (filter.vaultId && e.vaultId !== filter.vaultId) continue;
      if (filter.type && e.type !== filter.type) continue;
      if (filter.tag && !e.tags.includes(filter.tag)) continue;
      if (q) {
        const hay = foldSearch([e.title, e.subtitle ?? '', ...e.tags, ...e.uris.map((u) => u.href)].join('\n'));
        if (!hay.includes(q)) continue;
      }
      out.push(toMeta(e));
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out;
  }

  /** Items saved before subtitles / the otp flag existed: compute them once per unlock, in memory only (a save persists them). */
  private async backfillSubtitles(): Promise<void> {
    const g = this.gen;
    for (const e of this.index.values()) {
      if (e.subtitle !== undefined && e.otp !== undefined) continue;
      const it = this.findBlobItem(e.id);
      let sub = '';
      let otp = false;
      try {
        if (it) { const full = await this.openItem(it); sub = itemSubtitle(full); otp = itemHasOtp(full); }
      } catch {
        // undecryptable: leave the type name as subtitle
      }
      if (g !== this.gen) return; // locked meanwhile
      if (e.subtitle === undefined) e.subtitle = sub;
      if (e.otp === undefined) e.otp = otp;
    }
  }

  async getItem(id: string): Promise<VaultItem | null> {
    this.requireUnlocked();
    const it = this.findBlobItem(id);
    if (!it || !this.index.has(id)) return null;
    return this.openItem(it);
  }

  /** Save a whole item. Its files stay as stored: the caller's copy may be older than an upload or a sync. */
  saveItem(item: VaultItem): Promise<{ id: string }> {
    return this.exclusive(async () => {
      const g = this.gen;
      const d = this.draft();
      const id = await this.writeItem(d, await this.rebased(item));
      await this.commit(d, g);
      return { id };
    });
  }

  /**
   * Change one item from its current state, with no other save or sync merge in between. `fn` returns the new
   * item (files included), or null for no change. Resolves false when there was no such item or no change.
   * `noHistory`: for the next 2FA counter only, a change nobody would go back to; they must not push older passwords out of the history.
   */
  updateItem(id: string, fn: (cur: VaultItem) => VaultItem | null, opts: { noHistory?: boolean } = {}): Promise<boolean> {
    return this.exclusive(async () => {
      const g = this.gen;
      const cur = await this.getItem(id);
      this.assertGen(g);
      const next = cur && fn(cur);
      if (!next) return false;
      const d = this.draft();
      await this.writeItem(d, { ...next, id }, { files: true, noHistory: opts.noHistory });
      await this.commit(d, g);
      return true;
    });
  }

  /** Drop every previous version of one item (no new snapshot); returns how many were dropped. */
  clearHistory(id: string): Promise<number> {
    return this.exclusive(async () => {
      this.requireUnlocked();
      const g = this.gen;
      const sid = String(id);
      const it = this.findBlobItem(sid);
      if (!it || !this.index.has(sid)) throw new Error('item not found');
      const cur = await this.openItem(it);
      this.assertGen(g);
      const n = cur.history?.length ?? 0;
      if (n > 0) {
        const d = this.draft();
        await this.writeItem(d, cur, { dropHistory: true });
        await this.commit(d, g);
      }
      return n;
    });
  }

  /**
   * Save many items with one storage write (an import): writing the whole blob per item made a
   * 2000-item import take ~25 s. A lock mid-way aborts it; nothing is written, unlock reloads storage.
   */
  saveItems(items: VaultItem[]): Promise<string[]> {
    return this.exclusive(async () => {
      const g = this.gen;
      const d = this.draft();
      const ids: string[] = [];
      for (const it of items) ids.push(await this.writeItem(d, it));
      if (ids.length > 0) await this.commit(d, g);
      return ids;
    });
  }

  /** Seal an item into the draft; callers hold the exclusive() mutex and commit. `files`: take item.attachments instead of the stored ones. */
  /**
   * An editor can stay open while a sync brings a newer version: then what was edited goes on top of that version,
   * and everything the editor did not touch stays as it is now.
   */
  private async rebased(item: VaultItem): Promise<VaultItem> {
    const from = item.lineage?.at(-1);
    const stored = from && this.blob?.items.find((i) => i.id === item.id);
    if (!from || !stored) return item;
    const cur = await this.openItem(stored);
    if (ownId(cur) === from) return item;
    const ik = await cryptoEngine.unwrapKey(this.vaultKey(stored.vaultId), stored.wrappedItemKey, wrapItemAad(stored.vaultId, item.id));
    const base = await this.versionOf([cur], [from], ik);
    return base ? mergeCopies(item, cur, base) : item;
  }

  private async writeItem(d: Draft, item: VaultItem, opts: { dropHistory?: boolean; noHistory?: boolean | undefined; files?: boolean } = {}): Promise<string> {
      this.requireUnlocked();
      const { blob } = d;
      const g = this.gen;
      const id = item.id || crypto.randomUUID();
      const existing = blob.items.find((i) => i.id === id);
      const prior = existing ? await this.openItem(existing) : null;
      this.assertGen(g);
      const now = Date.now();

      const vaultId = this.vaultKeys.has(item.vaultId) ? item.vaultId : (prior?.vaultId ?? this.defaultVaultId());
      const vk = this.vaultKey(vaultId);

      const itemKey = existing
        ? await cryptoEngine.unwrapKey(
            this.vaultKey(existing.vaultId),
            existing.wrappedItemKey,
            wrapItemAad(existing.vaultId, id),
          )
        : await cryptoEngine.generateItemKey();

      let history = opts.dropHistory ? [] : prior?.history ?? item.history ?? [];
      if (prior && !opts.dropHistory && !opts.noHistory) history = [...history, await this.snapshot(itemKey, prior)].slice(-this.maxHistory);

      const { lineage: _l, sameAs: _s, attachments, ...content } = item;
      const next: VaultItem = {
        ...content,
        id,
        vaultId,
        createdAt: prior?.createdAt ?? (item.createdAt || now),
        updatedAt: prior ? Math.max(now, prior.updatedAt + 1) : now,
        history,
      };
      next.lineage = [...(prior ? [...lineageOf(prior), ownId(prior)] : []), versionId(next.updatedAt)].slice(-MAX_LINEAGE);
      if (prior && (opts.noHistory || opts.dropHistory)) next.sameAs = [ownId(next), prior.sameAs?.[0] === ownId(prior) ? prior.sameAs[1] : ownId(prior)];
      const files = prior && !opts.files ? prior.attachments : attachments;
      if (files?.length) next.attachments = files;

      const tomb = blob.tombstones?.find((t) => t.id === id);
      const ver = Math.max((d.idx.get(id) ?? this.index.get(id))?.ver ?? 0, tomb?.ver ?? 0) + 1;
      const { entry, idx } = await this.sealEntry(next, itemKey, vk, ver);
      this.replaceBlobItem(blob, entry);
      if (tomb && blob.tombstones) blob.tombstones = blob.tombstones.filter((t) => t.id !== id);
      blob.updatedAt = now;
      d.idx.set(id, idx);
      return id;
  }

  /** History entry of an item. Attachments are left out (they would multiply the blob size by maxHistory). */
  private async snapshot(itemKey: RawKey, item: VaultItem): Promise<NonNullable<VaultItem['history']>[number]> {
    const { history: _h, attachments: _a, lineage: _l, ...snap } = item;
    return { at: item.updatedAt, v: ownId(item), snapshot: await this.sealJson(itemKey, snap, histAad(item.id)) };
  }

  private async openSnapshot(itemKey: RawKey, id: string, s: Sealed): Promise<VaultItem> {
    const bytes = await cryptoEngine.open(itemKey, s, histAad(id));
    try {
      return parseBytes<VaultItem>(bytes);
    } finally {
      cryptoEngine.zero(bytes);
    }
  }

  async listHistory(id: string): Promise<Array<{ at: number; index: number }>> {
    this.requireUnlocked();
    const g = this.gen;
    const it = this.findBlobItem(id);
    if (!it || !this.index.has(id)) return [];
    const cur = await this.openItem(it);
    this.assertGen(g);
    return (cur.history ?? []).map((h, index) => ({ at: h.at, index }));
  }

  restoreVersion(id: number | string, index: number): Promise<void> {
    return this.exclusive(async () => {
      this.requireUnlocked();
      const g = this.gen;
      const sid = String(id);
      const it = this.findBlobItem(sid);
      if (!it || !this.index.has(sid)) throw new Error('item not found');
      const cur = await this.openItem(it);
      const entry = cur.history?.[index];
      if (!Number.isInteger(index) || !entry) throw new Error('history entry not found');
      const ik = await cryptoEngine.unwrapKey(this.vaultKey(it.vaultId), it.wrappedItemKey, wrapItemAad(it.vaultId, sid));
      const snap = await this.openSnapshot(ik, sid, entry.snapshot);
      this.assertGen(g);
      // writeItem seals the pre-restore state as a new history entry and keeps history and files.
      // Where the item lives (list, archive, trash, favorites) is not content: an old version must not move it to the trash.
      const d = this.draft();
      await this.writeItem(d, { ...keepCounters(snap, cur), id: sid, vaultId: cur.vaultId, trashed: cur.trashed, archived: cur.archived, favorite: cur.favorite });
      await this.commit(d, g);
    });
  }

  private toIndex(i: VaultItem, ver: number, dataHash: string): IndexEntry {
    return { ...toMeta(i), subtitle: itemSubtitle(i), otp: itemHasOtp(i), uris: i.uris.map((u) => ({ href: u.href, match: u.match })), ver, dataHash };
  }

  private async sealEntry(
    item: VaultItem,
    itemKey: RawKey,
    vk: RawKey,
    ver: number,
  ): Promise<{ entry: BlobItem; idx: IndexEntry }> {
    const wrappedItemKey = await cryptoEngine.wrapKey(vk, itemKey, wrapItemAad(item.vaultId, item.id));
    const data = await this.sealJson(itemKey, item, itemAad(item.id));
    const idx = this.toIndex(item, ver, await sha256Hex(data.ct));
    const meta = await this.sealJson(vk, idx, metaAad(item.id));
    return { entry: { id: item.id, vaultId: item.vaultId, wrappedItemKey, data, meta }, idx };
  }

  private replaceBlobItem(blob: AccountBlob, entry: BlobItem): void {
    const i = blob.items.findIndex((x) => x.id === entry.id);
    if (i >= 0) blob.items[i] = entry;
    else blob.items.push(entry);
  }

  async deleteItem(id: string, hard = false): Promise<void> {
    this.requireUnlocked();
    if (!hard) {
      await this.updateItem(id, (item) => (item.trashed ? null : { ...item, trashed: true }));
      return;
    }
    await this.exclusive(async () => {
      const accountKey = this.requireUnlocked();
      const g = this.gen;
      const d = this.draft();
      const { blob } = d;
      const prev = Math.max(this.index.get(id)?.ver ?? 0, blob.tombstones?.find((t) => t.id === id)?.ver ?? 0);
      const t = { id, deletedAt: Date.now(), ver: prev + 1 };
      const proof = await cryptoEngine.seal(accountKey, TOMB_PLAINTEXT, tombAad(t));
      blob.items = blob.items.filter((i) => i.id !== id);
      blob.tombstones = [...(blob.tombstones ?? []).filter((x) => x.id !== id), { ...t, proof }];
      blob.updatedAt = Date.now();
      await this.commit(d, g);
      this.index.delete(id);
    });
  }

  async revealSecret(id: string, fieldId: string): Promise<string | null> {
    const item = await this.getItem(id);
    if (!item) return null;
    for (const s of item.sections) {
      for (const f of s.fields) {
        if (f.id === fieldId) return f.value;
      }
    }
    return null;
  }

  async listVaults(): Promise<Vault[]> {
    this.requireUnlocked();
    const out: Vault[] = [];
    for (const v of this.blob?.vaults ?? []) out.push({ ...v.meta, wrappedKey: v.wrappedKey });
    return out;
  }

  async itemsForOrigin(origin: string): Promise<ItemMeta[]> {
    this.requireUnlocked();
    await this.backfillSubtitles();
    const out: ItemMeta[] = [];
    for (const e of this.index.values()) {
      if (e.trashed || e.archived) continue;
      if (e.uris.some((u) => uriMatchesOrigin(u, origin))) out.push(toMeta(e));
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out;
  }

  // ---------- sync ----------

  async exportBlob(): Promise<AccountBlob | null> {
    await this.ensureLoaded();
    return this.blob ? structuredClone(this.blob) : null;
  }

  /** Open + verify a remote entry: key unwrap (AAD-bound), meta, id/vault, data hash, data decrypt. */
  private async verifyRemote(r: BlobItem, rvk: RawKey): Promise<{ m: IndexEntry; item: VaultItem; ik: RawKey }> {
    const ik = await cryptoEngine.unwrapKey(rvk, r.wrappedItemKey, wrapItemAad(r.vaultId, r.id));
    const m = await this.openMeta(rvk, r);
    if (m.id !== r.id || m.vaultId !== r.vaultId) throw new Error('id mismatch');
    if (!Number.isInteger(m.ver) || m.ver < 0) throw new Error('bad version');
    if (typeof m.updatedAt !== 'number' || !Number.isFinite(m.updatedAt)) throw new Error('bad updatedAt');
    if (!Array.isArray(m.tags) || !Array.isArray(m.uris)) throw new Error('bad meta');
    if (m.dataHash !== (await sha256Hex(r.data.ct))) throw new Error('data hash mismatch');
    const bytes = await cryptoEngine.open(ik, r.data, itemAad(r.id));
    try {
      const item = parseBytes<VaultItem>(bytes);
      if (item.id !== r.id) throw new Error('data id mismatch');
      return { m, item, ik };
    } finally {
      cryptoEngine.zero(bytes);
    }
  }

  /** The content of the first of `ids` that can still be found: in a history, or in a later version with the same content. */
  private async versionOf(copies: VaultItem[], ids: string[], ik: RawKey): Promise<VaultItem | null> {
    const snaps = copies.flatMap((i) => i.history ?? []);
    const open = (h: (typeof snaps)[number]) => this.openSnapshot(ik, copies[0]!.id, h.snapshot).catch(() => null);
    let alike: Map<string, VaultItem> | undefined;
    for (const v of ids) {
      const direct = snaps.find((h) => histId(h) === v);
      const found = direct && (await open(direct));
      if (found) return found;
      if (!alike) {
        alike = new Map();
        for (const h of snaps) { const s = await open(h); if (s?.sameAs?.[0] === histId(h)) alike.set(s.sameAs[1], s); }
        for (const i of copies) if (i.sameAs?.[0] === ownId(i)) alike.set(i.sameAs[1], i);
      }
      const other = alike.get(v);
      if (other) return other;
    }
    return null;
  }

  /**
   * One item out of two copies that were changed apart. The newer copy wins, gets what only the older one changed,
   * and both stay in the history, so no edit is lost without a trace. Its new save time makes it a descendant of both.
   */
  private async mergeDiverged(win: VaultItem, lose: VaultItem, ik: RawKey): Promise<VaultItem> {
    const [wl, ll] = [lineageOf(win), lineageOf(lose)];
    const common = wl.filter((at) => ll.includes(at));
    const snaps = [...(win.history ?? []), ...(lose.history ?? [])];
    const merged = mergeCopies(win, lose, await this.versionOf([win, lose], common.reverse(), ik));
    delete merged.sameAs;
    // a version one side knows of but no longer holds was cleared there ("delete history"): do not bring it back
    const cleared = (line: string[], i: VaultItem) => new Set(line.filter((v) => !i.history?.some((h) => histId(h) === v)));
    const [wc, lc] = [cleared(wl, win), cleared(ll, lose)];
    const kept = new Map(snaps.filter((h) => !wc.has(histId(h)) && !lc.has(histId(h))).map((h) => [histId(h), h]));
    const parents = [ownId(lose), ownId(win)];
    for (const i of [lose, win]) kept.set(ownId(i), await this.snapshot(ik, i));
    merged.history = [...kept.values()].sort((a, b) => a.at - b.at).slice(-this.maxHistory);
    merged.updatedAt = Math.max(win.updatedAt, lose.updatedAt) + 1;
    // two devices merging the same two copies at the same moment make the same version, so its id comes from them
    const id = `${merged.updatedAt}-${(await sha256Hex(parents.sort().join())).slice(0, 12)}`;
    merged.lineage = [...[...new Set([...wl, ...ll, ...parents])].sort(byTime), id].slice(-MAX_LINEAGE);
    merged.createdAt = Math.min(win.createdAt, lose.createdAt);
    return merged;
  }

  /**
   * Merge a remote blob. Items that fail verification are skipped; reasons are
   * available from integrityWarnings(). Merge order: (ver, then updatedAt); copies changed apart are merged (mergeDiverged).
   * Resolves true when this vault now holds something `remote` lacks.
   */
  importBlob(remote: AccountBlob): Promise<boolean> {
    return this.exclusive(async () => {
      const accountKey = this.requireUnlocked();
      const g = this.gen;
      const blob = this.blob;
      if (!blob) throw new Error('vault is locked');
      if (remote.v !== 1) throw new Error('unsupported blob version');
      if (remote.kdf.salt !== blob.kdf.salt) throw new Error('remote blob belongs to a different account');
      const aad = unlockAad(blob.kdf);
      const raad = unlockAad(remote.kdf);
      if (aad.length !== raad.length || aad.some((b, i) => b !== raad[i])) throw new Error('kdf parameters differ');
      // proves the remote shares our account key (and kdf params)
      cryptoEngine.zero(await cryptoEngine.open(accountKey, remote.unlockCheck, raad));

      const warnings: string[] = [];
      const now = Date.now();

      // vaults
      const remoteKeys = new Map<string, RawKey>();
      const newVaults: BlobVault[] = [];
      for (const v of remote.vaults) {
        try {
          const rk = await cryptoEngine.unwrapKey(accountKey, v.wrappedKey, wrapVaultAad(v.meta.id));
          remoteKeys.set(v.meta.id, rk);
          if (!this.vaultKeys.has(v.meta.id)) newVaults.push({ meta: { ...v.meta }, wrappedKey: v.wrappedKey });
        } catch {
          warnings.push(`vault ${v.meta.id}: failed to unwrap`);
        }
      }
      this.assertGen(g);

      // tombstones: local + authenticated remote, highest ver per id
      const tombs = new Map<string, Tombstone>();
      for (const t of blob.tombstones ?? []) tombs.set(t.id, t);
      const rawTombs = (remote as StoreBlob).tombstones;
      for (const t of Array.isArray(rawTombs) ? rawTombs : []) {
        try {
          if (typeof t.id !== 'string' || !Number.isInteger(t.ver) || t.ver < 0 || typeof t.deletedAt !== 'number') {
            throw new Error('bad tombstone');
          }
          cryptoEngine.zero(await cryptoEngine.open(accountKey, t.proof, tombAad(t)));
          const cur = tombs.get(t.id);
          if (!cur || cur.ver < t.ver) tombs.set(t.id, { id: t.id, deletedAt: t.deletedAt, ver: t.ver, proof: t.proof });
        } catch {
          warnings.push(`tombstone ${String(t?.id)}: invalid, ignored`);
        }
      }

      // items
      const accepted: Array<{ entry: BlobItem; idx: IndexEntry }> = [];
      const same = new Set<string>(); // items the remote holds in the version we end up with (or a newer one)
      let ahead = false;
      for (const r of remote.items) {
        const rvk = remoteKeys.get(r.vaultId);
        if (!rvk) {
          warnings.push(`item ${r.id}: unknown vault`);
          continue;
        }
        let m: IndexEntry;
        let item: VaultItem;
        let ik: RawKey;
        try {
          ({ m, item, ik } = await this.verifyRemote(r, rvk));
        } catch {
          warnings.push(`item ${r.id}: remote integrity check failed, not merged`);
          continue;
        }
        const tomb = tombs.get(r.id);
        if (tomb && tomb.ver >= m.ver) { ahead = true; continue; } // deleted: do not resurrect
        const rUpdated = Math.min(m.updatedAt, now + MAX_SKEW_MS);
        const local = this.index.get(r.id);
        const lit = local && local.dataHash !== m.dataHash ? this.findBlobItem(r.id) : undefined;
        if (local && lit) {
          const mine = await this.openItem(lit).catch(() => null); // damaged local copy: the usual rule below decides
          if (mine && diverged(mine, item, this.maxHistory)) {
            const newer = local.updatedAt === rUpdated ? ownId(mine) > ownId(item) : local.updatedAt > rUpdated; // both devices pick the same
            const merged = newer ? await this.mergeDiverged(mine, item, ik) : await this.mergeDiverged(item, mine, ik);
            accepted.push(await this.sealEntry({ ...merged, vaultId: mine.vaultId }, ik, this.vaultKey(mine.vaultId), Math.max(local.ver, m.ver) + 1));
            if (tomb) tombs.delete(r.id);
            continue;
          }
        }
        if (!local || local.ver < m.ver || (local.ver === m.ver && local.updatedAt <= m.updatedAt)) same.add(r.id);
        if (local && (local.ver > m.ver || (local.ver === m.ver && local.updatedAt >= rUpdated))) continue;
        const lvk = this.vaultKeys.get(r.vaultId) ?? rvk;
        const idx: IndexEntry = { ...m, updatedAt: rUpdated };
        accepted.push({
          idx,
          entry: {
            id: r.id,
            vaultId: r.vaultId,
            // re-wrap under the local vault key (identical in practice, safe if they diverged)
            wrappedItemKey: await cryptoEngine.wrapKey(lvk, ik, wrapItemAad(r.vaultId, r.id)),
            data: r.data,
            meta: await this.sealJson(lvk, idx, metaAad(r.id)),
          },
        });
        if (tomb) tombs.delete(r.id); // newer than the deletion
      }
      this.assertGen(g);

      const d = this.draft();
      d.blob.vaults.push(...newVaults);
      for (const a of accepted) {
        this.replaceBlobItem(d.blob, a.entry);
        d.idx.set(a.entry.id, a.idx);
      }
      const gone = new Set<string>();
      for (const t of tombs.values()) {
        const local = d.idx.get(t.id) ?? this.index.get(t.id);
        if (!local || local.ver <= t.ver) gone.add(t.id);
      }
      d.blob.items = d.blob.items.filter((i) => !gone.has(i.id));
      d.blob.tombstones = [...tombs.values()];
      // the account's share keypair is the one that reached the server first: shares may already be sealed to it,
      // and every upload has merged the server's copy before, so all devices end with the same one
      if (remote.accountPrivateKey && remote.accountPublicKey && remote.accountPublicKey !== blob.accountPublicKey) {
        let adopt = false;
        try {
          // H-A2: the plaintext public key must be the public half of the sealed private key
          adopt = await this.keyPairMatches(accountKey, remote.accountPrivateKey, remote.accountPublicKey);
          if (!adopt) warnings.push('account keypair: public key does not match private key, rejected');
        } catch {
          warnings.push('account keypair: invalid, ignored');
        }
        this.assertGen(g);
        if (adopt && remote.accountPrivateKey && remote.accountPublicKey) {
          d.blob.accountPublicKey = remote.accountPublicKey;
          d.blob.accountPrivateKey = remote.accountPrivateKey;
        }
      }
      d.blob.updatedAt = Math.max(blob.updatedAt, Math.min(remote.updatedAt, now + MAX_SKEW_MS));
      const theirTombs = new Map((Array.isArray(rawTombs) ? rawTombs : []).map((t) => [t?.id, t?.ver]));
      ahead ||= d.blob.items.some((i) => !same.has(i.id))
        || [...tombs.values()].some((t) => (theirTombs.get(t.id) ?? -1) < t.ver)
        || d.blob.vaults.some((v) => !remoteKeys.has(v.meta.id))
        || (!!d.blob.accountPrivateKey && d.blob.accountPublicKey !== remote.accountPublicKey)
        || (!!d.blob.aliasApiKey && !remote.aliasApiKey);
      await this.commit(d, g);
      this.warnings = warnings;
      if (g !== this.gen) return ahead;
      for (const v of newVaults) this.vaultKeys.set(v.meta.id, remoteKeys.get(v.meta.id)!);
      for (const id of gone) this.index.delete(id);
      return ahead;
    });
  }
}

export { PassVaultStore as MemoryVaultStore };

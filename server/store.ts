/**
 * Account blob store. The server treats `blobJson` as an OPAQUE string: it is never
 * parsed, logged, or inspected. Only a SHA-256 hash of the bearer token is kept.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';

export interface BlobRecord {
  blobJson: string;
  version: number;
  updatedAt: number;
}

interface AccountRecord {
  tokenHash: string; // hex sha-256 of the bearer token (anonymous accounts; '' for email accounts)
  sessions?: string[]; // hex sha-256 of email-login session tokens, newest last
  blob: BlobRecord | null;
  publicKey?: string;
  inbox?: InboxItem[];
}

export interface InboxItem {
  id: string;
  from: string;
  envelope: string;
}

export class BlobStore {
  private accounts = new Map<string, AccountRecord>();

  constructor(private readonly filePath?: string) {
    if (filePath && existsSync(filePath)) {
      const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, AccountRecord>;
      for (const [id, rec] of Object.entries(raw)) this.accounts.set(id, rec);
    }
  }

  createAccount(id: string, tokenHash: string): void {
    this.accounts.set(id, { tokenHash, blob: null });
    this.persist();
  }

  /** every token hash that may act for this account (legacy token + login sessions) */
  tokenHashes(id: string): string[] {
    const a = this.accounts.get(id);
    if (!a) return [];
    return [...(a.tokenHash ? [a.tokenHash] : []), ...(a.sessions ?? [])];
  }

  /** Add a login session; keeps the newest `max` so old devices age out. */
  addSession(id: string, tokenHash: string, max = 20): void {
    const acc = this.accounts.get(id);
    if (!acc) throw new Error('unknown account');
    acc.sessions = [...(acc.sessions ?? []), tokenHash].slice(-max);
    this.persist();
  }

  removeSession(id: string, tokenHash: string): void {
    const acc = this.accounts.get(id);
    if (!acc?.sessions) return;
    acc.sessions = acc.sessions.filter((h) => h !== tokenHash);
    this.persist();
  }

  /** Keep only `keep` (password change signs every other device out). */
  clearSessions(id: string, keep: string): void {
    const acc = this.accounts.get(id);
    if (!acc) return;
    acc.sessions = acc.sessions?.includes(keep) ? [keep] : [];
    if (acc.tokenHash !== keep) acc.tokenHash = '';
    this.persist();
  }

  get(id: string): BlobRecord | null {
    return this.accounts.get(id)?.blob ?? null;
  }

  currentVersion(id: string): number {
    return this.accounts.get(id)?.blob?.version ?? 0;
  }

  /** Store a new blob; caller has already checked If-Match. Returns the new version. */
  put(id: string, blobJson: string): number {
    const acc = this.accounts.get(id);
    if (!acc) throw new Error('unknown account');
    const version = (acc.blob?.version ?? 0) + 1;
    acc.blob = { blobJson, version, updatedAt: Date.now() };
    this.persist();
    return version;
  }

  hasAccount(id: string): boolean {
    return this.accounts.has(id);
  }

  setPublicKey(id: string, publicKey: string): void {
    const acc = this.accounts.get(id);
    if (!acc) throw new Error('unknown account');
    acc.publicKey = publicKey;
    this.persist();
  }

  getPublicKey(id: string): string | null {
    return this.accounts.get(id)?.publicKey ?? null;
  }

  /** Append to inbox; returns new id, null when unknown account, 'full' when at cap. */
  addInbox(id: string, from: string, envelope: string, maxItems: number): string | null {
    const acc = this.accounts.get(id);
    if (!acc) return null;
    const inbox = (acc.inbox ??= []);
    if (inbox.length >= maxItems) return 'full';
    const itemId = randomUUID();
    inbox.push({ id: itemId, from, envelope });
    this.persist();
    return itemId;
  }

  listInbox(id: string): InboxItem[] {
    return [...(this.accounts.get(id)?.inbox ?? [])];
  }

  removeInbox(id: string, shareId: string): boolean {
    const inbox = this.accounts.get(id)?.inbox;
    if (!inbox) return false;
    const i = inbox.findIndex((x) => x.id === shareId);
    if (i < 0) return false;
    inbox.splice(i, 1);
    this.persist();
    return true;
  }

  private persist(): void {
    if (!this.filePath) return;
    const obj: Record<string, AccountRecord> = {};
    for (const [id, rec] of this.accounts) obj[id] = rec;
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(obj), 'utf8');
    renameSync(tmp, this.filePath);
  }
}

export interface ShareRecord {
  envelope: string;
  expiresAt: number;
}

/** One-view share store. Envelopes are opaque ciphertext; take() deletes on first read. */
export class ShareStore {
  private shares = new Map<string, ShareRecord>();

  constructor(
    private readonly filePath?: string,
    private readonly now: () => number = Date.now,
  ) {
    if (filePath && existsSync(filePath)) {
      const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, ShareRecord>;
      for (const [t, r] of Object.entries(raw)) this.shares.set(t, r);
    }
  }

  put(token: string, envelope: string, ttlMs: number): void {
    this.sweep();
    this.shares.set(token, { envelope, expiresAt: this.now() + ttlMs });
    this.persist();
  }

  /** Return the envelope and burn it. null when missing, expired or already viewed. */
  take(token: string): string | null {
    const rec = this.shares.get(token);
    if (!rec) return null;
    // expiry first: an expired share is never served and is left for sweep() rather than burned.
    // take() is synchronous, so two concurrent GETs can never both observe the record.
    if (rec.expiresAt <= this.now()) return null;
    this.shares.delete(token);
    this.persist();
    return rec.envelope;
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, r] of this.shares) if (r.expiresAt <= t) this.shares.delete(k);
  }

  private persist(): void {
    if (!this.filePath) return;
    const obj: Record<string, ShareRecord> = {};
    for (const [k, r] of this.shares) obj[k] = r;
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(obj), 'utf8');
    renameSync(tmp, this.filePath);
  }
}

/**
 * Account blob store. The server treats `blobJson` as an OPAQUE string: it is never
 * parsed, logged, or inspected. Only a SHA-256 hash of the bearer token is kept.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { writeJson } from './file';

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
  /** password change in progress: the login that goes with `blob`, until users.json has it */
  login?: unknown;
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
    this.commit(id, { tokenHash, blob: null });
  }

  /** every token hash that may act for this account (legacy token + login sessions) */
  tokenHashes(id: string): string[] {
    const a = this.accounts.get(id);
    if (!a) return [];
    return [...(a.tokenHash ? [a.tokenHash] : []), ...(a.sessions ?? [])];
  }

  /** Add a login session; keeps the newest `max` so old devices age out. */
  addSession(id: string, tokenHash: string, max = 20): void {
    const acc = this.need(id);
    this.commit(id, { ...acc, sessions: [...(acc.sessions ?? []), tokenHash].slice(-max) });
  }

  removeSession(id: string, tokenHash: string): void {
    const acc = this.accounts.get(id);
    if (acc?.sessions) this.commit(id, { ...acc, sessions: acc.sessions.filter((h) => h !== tokenHash) });
  }

  /** Keep only `keep` (password change signs every other device out). */
  clearSessions(id: string, keep: string): void {
    const acc = this.accounts.get(id);
    if (acc) this.commit(id, onlySession(acc, keep));
  }

  forgetLogin(id: string): void {
    const acc = this.accounts.get(id);
    if (acc?.login) this.commit(id, { ...acc, login: undefined });
  }

  logins(): Array<[string, unknown]> {
    return [...this.accounts].flatMap(([id, a]) => (a.login ? [[id, a.login] as [string, unknown]] : []));
  }

  get(id: string): BlobRecord | null {
    return this.accounts.get(id)?.blob ?? null;
  }

  currentVersion(id: string): number {
    return this.accounts.get(id)?.blob?.version ?? 0;
  }

  /** Store a new blob; caller has already checked If-Match. Returns the new version. `rekey`: a password change, so also store its login and sign every other device out. */
  put(id: string, blobJson: string, rekey?: { keepSession: string; login: unknown }): number {
    const acc = this.need(id);
    const version = (acc.blob?.version ?? 0) + 1;
    this.commit(id, { ...(rekey ? { ...onlySession(acc, rekey.keepSession), login: rekey.login } : acc), blob: { blobJson, version, updatedAt: Date.now() } });
    return version;
  }

  hasAccount(id: string): boolean {
    return this.accounts.has(id);
  }

  setPublicKey(id: string, publicKey: string): void {
    this.commit(id, { ...this.need(id), publicKey });
  }

  getPublicKey(id: string): string | null {
    return this.accounts.get(id)?.publicKey ?? null;
  }

  /** Append to inbox; returns new id, null when unknown account, 'full' when at the item or size cap. */
  addInbox(id: string, from: string, envelope: string, maxItems: number, maxChars = Infinity): string | null {
    const acc = this.accounts.get(id);
    if (!acc) return null;
    const inbox = acc.inbox ?? [];
    if (inbox.length >= maxItems || inbox.reduce((n, x) => n + x.envelope.length, envelope.length) > maxChars) return 'full';
    const itemId = randomUUID();
    this.commit(id, { ...acc, inbox: [...inbox, { id: itemId, from, envelope }] });
    return itemId;
  }

  listInbox(id: string): InboxItem[] {
    return [...(this.accounts.get(id)?.inbox ?? [])];
  }

  removeInbox(id: string, shareId: string): boolean {
    const acc = this.accounts.get(id);
    const inbox = acc?.inbox?.filter((x) => x.id !== shareId);
    if (!acc || !inbox || inbox.length === acc.inbox!.length) return false;
    this.commit(id, { ...acc, inbox });
    return true;
  }

  private need(id: string): AccountRecord {
    const acc = this.accounts.get(id);
    if (!acc) throw new Error('unknown account');
    return acc;
  }

  /** File first, memory after: when the disk is full the request fails and both still agree. */
  private commit(id: string, rec: AccountRecord): void {
    if (this.filePath) writeJson(this.filePath, { ...Object.fromEntries(this.accounts), [id]: rec });
    this.accounts.set(id, rec);
  }
}

const onlySession = (acc: AccountRecord, keep: string): AccountRecord =>
  ({ ...acc, sessions: acc.sessions?.includes(keep) ? [keep] : [], tokenHash: acc.tokenHash === keep ? keep : '' });

export interface ShareRecord {
  envelope: string;
  expiresAt: number;
}

/** All pending one-time links together. At this size one rewrite of the file takes about 0.2 s. */
export const MAX_SHARES_CHARS = 32 * 1024 * 1024;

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

  /** false when the store is full: anyone may post here, and every change rewrites the whole file. */
  put(token: string, envelope: string, ttlMs: number, maxChars = MAX_SHARES_CHARS): boolean {
    const t = this.now();
    const next = new Map([...this.shares].filter(([, r]) => r.expiresAt > t));
    let total = envelope.length;
    for (const r of next.values()) total += r.envelope.length;
    if (total > maxChars) return false;
    next.set(token, { envelope, expiresAt: t + ttlMs });
    this.commit(next);
    return true;
  }

  /** Return the envelope and burn it. null when missing, expired or already viewed. */
  take(token: string): string | null {
    const rec = this.shares.get(token);
    if (!rec) return null;
    // expiry first: an expired share is never served; the next put() drops it.
    // take() is synchronous, so two concurrent GETs can never both observe the record.
    if (rec.expiresAt <= this.now()) return null;
    const next = new Map(this.shares);
    next.delete(token);
    this.commit(next); // throws on a full disk: the share is then still there for the next try
    return rec.envelope;
  }

  private commit(next: Map<string, ShareRecord>): void {
    if (this.filePath) writeJson(this.filePath, Object.fromEntries(next));
    this.shares = next;
  }
}

/**
 * Sync client. Talks to the PassVault sync server (server/). The server only ever sees the
 * serialized, already-encrypted AccountBlob; this client never sends keys or plaintext.
 */
import type { AccountBlob, VaultStore } from '@core/vault/types';

export type FetchFn = typeof fetch;

/** The server's body limit (server/index.ts MAX_BODY). */
export const MAX_PUSH_CHARS = 16 * 1024 * 1024;
/** Body of a vault upload; the blob is base64 and ASCII, so its length is its size in bytes. */
export const pushBody = (blob: AccountBlob): string => JSON.stringify({ blob: JSON.stringify(blob) });

/** chrome.storage hands objects back with their keys sorted, so a plain JSON comparison sees a change where there is none. */
const canonical = (blob: AccountBlob | null): string => JSON.stringify(blob, (_, v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);

export interface SyncConfig {
  serverUrl: string;
  accountId: string;
  token: string;
}

export type PushResult = { version: number; etag?: string } | { conflict: true; version: number };

export interface SyncResult {
  /** what happened */
  action: 'pulled' | 'pushed' | 'merged' | 'noop';
  version: number;
  /** a remote blob existed and was merged into the local store */
  merged: boolean;
  /** local state was uploaded */
  pushed: boolean;
  /** a conflict was hit and resolved by re-merging */
  retried: boolean;
}

export class SyncError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'SyncError';
  }
}

export class SyncClient {
  private cfg: SyncConfig | null = null;
  /** what the server held after the last sync, and the local vault that matched it */
  private last: { version: number; etag?: string | undefined; local: string } | null = null;

  constructor(private readonly fetchFn: FetchFn = (...a) => fetch(...a)) {}

  configure(cfg: SyncConfig): void {
    const next = { ...cfg, serverUrl: cfg.serverUrl.replace(/\/+$/, '') };
    if (next.serverUrl !== this.cfg?.serverUrl || next.accountId !== this.cfg.accountId) this.last = null;
    this.cfg = next;
  }

  static async register(serverUrl: string, fetchFn: FetchFn = (...a) => fetch(...a)): Promise<{ accountId: string; token: string }> {
    const res = await fetchFn(`${serverUrl.replace(/\/+$/, '')}/v1/accounts`, { method: 'POST' });
    if (!res.ok) throw new SyncError('register failed', res.status);
    const j = (await res.json()) as { accountId: string; token: string };
    return { accountId: j.accountId, token: j.token };
  }

  private c(): SyncConfig {
    if (!this.cfg) throw new Error('SyncClient not configured');
    return this.cfg;
  }

  private url(suffix: string): string {
    const c = this.c();
    return `${c.serverUrl}/v1/accounts/${encodeURIComponent(c.accountId)}/${suffix}`;
  }

  private auth(): Record<string, string> {
    return { Authorization: `Bearer ${this.c().token}` };
  }

  pull(): Promise<{ blob: AccountBlob; version: number; etag?: string } | null>;
  /** 'same': the server still holds what `etag` names */
  pull(etag: string | undefined): Promise<{ blob: AccountBlob; version: number; etag?: string } | 'same' | null>;
  async pull(etag?: string): Promise<{ blob: AccountBlob; version: number; etag?: string } | 'same' | null> {
    const res = await this.fetchFn(this.url('blob'), { headers: { ...this.auth(), ...(etag ? { 'If-None-Match': etag } : {}) } });
    if (res.status === 404) return null;
    if (etag && res.status === 304) return 'same';
    if (!res.ok) throw new SyncError('pull failed', res.status);
    const j = (await res.json()) as { blob: string; version: number; etag?: string };
    return { ...j, blob: JSON.parse(j.blob) as AccountBlob };
  }

  async push(blob: AccountBlob, version: number): Promise<PushResult> {
    const body = pushBody(blob);
    if (body.length > MAX_PUSH_CHARS) throw new SyncError('vault too large to sync', 413);
    const res = await this.fetchFn(this.url('blob'), {
      method: 'PUT',
      headers: { ...this.auth(), 'Content-Type': 'application/json', 'If-Match': String(version) },
      body,
    });
    if (res.status === 409) {
      const j = (await res.json()) as { version: number };
      return { conflict: true, version: j.version };
    }
    if (!res.ok) throw new SyncError('push failed', res.status);
    return (await res.json()) as { version: number; etag?: string };
  }

  /** Pull, merge into the (unlocked) store, push what the server lacks. Retries once on conflict. */
  async sync(store: VaultStore): Promise<SyncResult> {
    let merged = false;
    for (const retried of [false, true]) {
      const before = canonical(await store.exportBlob());
      const changed = before !== this.last?.local;
      const remote = await this.pull(this.last?.etag);
      let ahead = true;
      if (remote === 'same') ahead = changed;
      else if (remote) {
        // a change made here since the last sync always goes up, also one the merge does not look at
        ahead = (await store.importBlob(remote.blob)) || (this.last !== null && changed);
        merged = true;
      }
      const at = remote === 'same' ? this.last! : { version: remote?.version ?? 0, etag: remote?.etag };
      const local = await store.exportBlob();
      if (!local || !ahead) {
        this.last = { ...at, local: canonical(local) };
        return { action: merged ? 'pulled' : 'noop', version: at.version, merged, pushed: false, retried };
      }
      const res = await this.push(local, at.version);
      if ('conflict' in res) continue;
      this.last = { ...res, local: canonical(local) };
      return { action: merged ? 'merged' : 'pushed', version: res.version, merged, pushed: true, retried };
    }
    throw new SyncError('sync conflict persisted after retry', 409);
  }

  /**
   * Upload the local vault without merging first, which also works once it is locked. Only when this client has
   * synced before; the server refuses it if another device was faster (false: the next sync merges).
   */
  async pushLocal(store: VaultStore): Promise<boolean> {
    const local = this.last && (await store.exportBlob());
    if (!this.last || !local) return false;
    if (canonical(local) === this.last.local) return true;
    const res = await this.push(local, this.last.version);
    if ('conflict' in res) return false;
    this.last = { ...res, local: canonical(local) };
    return true;
  }

  /**
   * Subscribe to server change events. Browser EventSource cannot send an Authorization
   * header, so this reads the SSE stream via fetch (works in MV3 service workers).
   * Returns an unsubscribe function; a no-op when streaming is unavailable. `onEnd`: the stream is over, whatever the reason.
   */
  subscribe(onChange: (version: number) => void, onEnd?: () => void): () => void {
    if (typeof AbortController === 'undefined') return () => {};
    const ctrl = new AbortController();
    const run = async (): Promise<void> => {
      const res = await this.fetchFn(this.url('events'), { headers: this.auth(), signal: ctrl.signal });
      if (!res.ok || !res.body) return;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (!/^event: change$/m.test(frame)) continue;
          const data = /^data: (.*)$/m.exec(frame)?.[1];
          if (!data) continue;
          try {
            onChange((JSON.parse(data) as { version: number }).version);
          } catch {
            /* ignore malformed frame */
          }
        }
      }
    };
    void run().catch(() => {}).finally(() => onEnd?.());
    return () => ctrl.abort();
  }
}

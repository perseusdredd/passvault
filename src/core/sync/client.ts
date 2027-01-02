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

export interface SyncConfig {
  serverUrl: string;
  accountId: string;
  token: string;
}

export type PushResult = { version: number } | { conflict: true; version: number };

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
  /** last server version we have seen (used as If-Match) */
  private knownVersion = 0;

  constructor(private readonly fetchFn: FetchFn = (...a) => fetch(...a)) {}

  configure(cfg: SyncConfig): void {
    this.cfg = { ...cfg, serverUrl: cfg.serverUrl.replace(/\/+$/, '') };
    this.knownVersion = 0;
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

  async pull(): Promise<{ blob: AccountBlob; version: number } | null> {
    const res = await this.fetchFn(this.url('blob'), { headers: this.auth() });
    if (res.status === 404) return null;
    if (!res.ok) throw new SyncError('pull failed', res.status);
    const j = (await res.json()) as { blob: string; version: number };
    this.knownVersion = j.version;
    return { blob: JSON.parse(j.blob) as AccountBlob, version: j.version };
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
    const j = (await res.json()) as { version: number };
    this.knownVersion = j.version;
    return { version: j.version };
  }

  /** Pull, merge into the (unlocked) store, push the merged result. Retries once on conflict. */
  async sync(store: VaultStore): Promise<SyncResult> {
    const remote = await this.pull();
    let merged = false;
    if (remote) {
      await store.importBlob(remote.blob);
      merged = true;
    }
    let version = remote?.version ?? 0;

    const local = await store.exportBlob();
    if (!local) return { action: remote ? 'pulled' : 'noop', version, merged, pushed: false, retried: false };

    let res = await this.push(local, version);
    let retried = false;
    if ('conflict' in res) {
      retried = true;
      const again = await this.pull();
      if (again) {
        await store.importBlob(again.blob);
        merged = true;
      }
      version = again?.version ?? 0;
      const merged2 = await store.exportBlob();
      if (!merged2) return { action: 'pulled', version, merged, pushed: false, retried };
      res = await this.push(merged2, version);
      if ('conflict' in res) throw new SyncError('sync conflict persisted after retry', 409);
    }
    return { action: merged ? 'merged' : 'pushed', version: res.version, merged, pushed: true, retried };
  }

  /**
   * Subscribe to server change events. Browser EventSource cannot send an Authorization
   * header, so this reads the SSE stream via fetch (works in MV3 service workers).
   * Returns an unsubscribe function; a no-op when streaming is unavailable.
   */
  subscribe(onChange: (version: number) => void): () => void {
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
    void run().catch(() => {});
    return () => ctrl.abort();
  }
}

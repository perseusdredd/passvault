import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cryptoEngine } from '@core/crypto/engine';
import { MemStorage } from '@core/vault/memStorage';
import { PassVaultStore } from '@core/vault/store';
import { SyncError } from '@core/sync';
import type { RpcMethod, RpcReq, SenderContext } from '@/lib/rpc';
import type { ConsentRequest, ConsentResult } from '@/lib/consent';
import { createHandlers } from './handlers';
import { dispatch } from './router';
import { memoryKv } from './kv';
import { createThrottle, MAX_FAILURES, backoffMs } from './throttle';
import { createClipboardClearer } from './lifecycle';
import { SYNC_CREDS_KEY, normalizeServerUrl } from './sync';

const fastKdf = () => ({ ...cryptoEngine.newKdfParams(), algo: 'pbkdf2' as const, iterations: 1000 });

function installFakeChrome() {
  const data: Record<string, unknown> = {};
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      local: {
        get: async (k: string) => (k in data ? { [k]: structuredClone(data[k]) } : {}),
        set: async (o: Record<string, unknown>) => void Object.assign(data, structuredClone(o)),
        remove: async (k: string) => void delete data[k],
      },
    },
  };
  return data;
}

async function setup(extra: Partial<Parameters<typeof createHandlers>[0]> = {}) {
  const data = installFakeChrome();
  const store = new PassVaultStore(new MemStorage(), { newKdf: fastKdf });
  await store.init();
  const syncKv = memoryKv();
  const syncCalls: Array<{ cfg: unknown }> = [];
  const pushes: string[] = [];
  let syncFail: Error | null = null;
  const handlers = createHandlers({
    store,
    syncKv,
    createSyncClient: () => {
      let cfg: unknown;
      return {
        configure: (c) => void (cfg = c),
        sync: async () => {
          syncCalls.push({ cfg });
          if (syncFail) throw syncFail;
        },
        pushLocal: async (s) => { pushes.push(s.state().state); return true; },
      };
    },
    registerAccount: async () => ({ accountId: 'acc-1', token: 'tok-secret' }),
    throttle: createThrottle(memoryKv()),
    ...extra,
  });
  const call = <M extends RpcMethod>(method: M, payload: RpcReq<M>, sender: SenderContext = { kind: 'extension' }) =>
    dispatch(handlers, { __passvault: true, method, payload }, sender) as Promise<any>;
  return { store, data, call, syncKv, syncCalls, pushes, failSync: (e: Error | null) => (syncFail = e) };
}

describe('sync handlers', () => {
  let c: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    c = await setup();
  });

  it('status is empty by default', async () => {
    expect(await c.call('sync.status', {})).toEqual({ enabled: false, configured: false });
  });

  it('register stores creds device-side, enables sync, returns token once', async () => {
    const r = await c.call('sync.register', { serverUrl: 'https://sync.example.com/' });
    expect(r).toEqual({ ok: true, accountId: 'acc-1', token: 'tok-secret' });
    expect(await c.syncKv.get(SYNC_CREDS_KEY)).toEqual({
      serverUrl: 'https://sync.example.com', accountId: 'acc-1', token: 'tok-secret',
    });
    const st = await c.call('sync.status', {});
    expect(st).toMatchObject({ enabled: true, configured: true });
    // token never leaks into settings or status
    expect(JSON.stringify((await c.call('settings.get', {})).settings)).not.toContain('tok-secret');
    expect(JSON.stringify(st)).not.toContain('tok-secret');
  });

  it('rejects insecure / malformed server urls', async () => {
    expect((await c.call('sync.register', { serverUrl: 'http://evil.example.com' })).ok).toBe(false);
    expect((await c.call('sync.link', { serverUrl: 'ftp://x', accountId: 'a', token: 't' })).ok).toBe(false);
    expect(normalizeServerUrl('http://localhost:8787')).toBe('http://localhost:8787');
  });

  it('link then disable keeps creds but clears enabled', async () => {
    expect((await c.call('sync.link', { serverUrl: 'https://s.example.com', accountId: 'a', token: 't' })).ok).toBe(true);
    expect((await c.call('sync.status', {})).enabled).toBe(true);
    await c.call('sync.disable', {});
    expect(await c.call('sync.status', {})).toMatchObject({ enabled: false, configured: true });
  });

  it('sync.now requires unlocked store, then runs and records lastSyncAt', async () => {
    await c.call('sync.link', { serverUrl: 'https://s.example.com', accountId: 'a', token: 't' });
    expect(await c.call('sync.now', {})).toEqual({ ok: false, error: 'locked' });
    await c.call('vault.create', { masterPassword: 'm' });
    expect(await c.call('sync.now', {})).toEqual({ ok: true });
    expect(c.syncCalls).toHaveLength(1);
    expect(c.syncCalls[0]?.cfg).toMatchObject({ accountId: 'a', token: 't' });
    expect(typeof (await c.call('sync.status', {})).lastSyncAt).toBe('number');
  });

  it('sync.now records a safe error', async () => {
    await c.call('sync.link', { serverUrl: 'https://s.example.com', accountId: 'a', token: 'tok-secret' });
    await c.call('vault.create', { masterPassword: 'm' });
    c.failSync(new SyncError('pull failed', 401));
    const r = await c.call('sync.now', {});
    expect(r.ok).toBe(false);
    const st = await c.call('sync.status', {});
    expect(st.lastError).toBe('pull failed (401)');
    expect(JSON.stringify(st)).not.toContain('tok-secret');
  });

  it('sync.now without creds reports not configured', async () => {
    await c.call('vault.create', { masterPassword: 'm' });
    expect(await c.call('sync.now', {})).toEqual({ ok: false, error: 'not configured' });
  });

  it('items.save debounces a sync when enabled and unlocked', async () => {
    await c.call('vault.create', { masterPassword: 'm' });
    await c.call('sync.link', { serverUrl: 'https://s.example.com', accountId: 'a', token: 't' });
    vi.useFakeTimers();
    try {
      const item = {
        id: '', type: 'login', title: 'x', vaultId: '', tags: [], favorite: false, archived: false,
        trashed: false, createdAt: 0, updatedAt: 0, uris: [], sections: [],
      } as never;
      await c.call('items.save', { item });
      await c.call('items.save', { item });
      await vi.advanceTimersByTimeAsync(3500);
      expect(c.syncCalls).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('locking right after a save uploads it at once, and only once', async () => {
    await c.call('vault.create', { masterPassword: 'm' });
    await c.call('sync.link', { serverUrl: 'https://s.example.com', accountId: 'a', token: 't' });
    await c.call('sync.now', {});
    const item = { id: '', type: 'login', title: 'x', vaultId: '', tags: [], favorite: false, archived: false, trashed: false, createdAt: 0, updatedAt: 0, uris: [], sections: [] } as never;
    await c.call('items.save', { item });
    await c.call('vault.lock', {});
    await vi.waitFor(() => expect(c.pushes).toEqual(['locked']));
    await c.call('vault.lock', {});
    await new Promise((r) => setTimeout(r, 20));
    expect(c.pushes).toHaveLength(1);
  });
});

describe('unlock throttle (M5)', () => {
  it('backoff grows then hard-locks', () => {
    expect(backoffMs(2)).toBe(0);
    expect(backoffMs(3)).toBe(2000);
    expect(backoffMs(4)).toBe(4000);
    expect(backoffMs(MAX_FAILURES)).toBeGreaterThanOrEqual(10 * 60_000);
  });

  it('blocks after repeated failures and resets on success', async () => {
    let t = 1_000_000;
    const throttle = createThrottle(memoryKv(), () => t);
    const c = await setup({ throttle });
    await c.call('vault.create', { masterPassword: 'right' });
    await c.call('vault.lock', {});
    for (let i = 0; i < 3; i++) {
      expect((await c.call('vault.unlock', { masterPassword: 'bad' })).error).toBe('Incorrect master password');
    }
    // 3rd failure sets a 2s delay: even the right password is refused
    const blocked = await c.call('vault.unlock', { masterPassword: 'right' });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/^throttled:\d+$/);
    t += 3000;
    expect((await c.call('vault.unlock', { masterPassword: 'right' })).ok).toBe(true);
    expect(await throttle.check()).toBeNull();
  });

  it('hard lockout after MAX_FAILURES', async () => {
    let t = 0;
    const throttle = createThrottle(memoryKv(), () => t);
    for (let i = 0; i < MAX_FAILURES; i++) {
      t += 10 * 60_000; // always past the previous delay
      await throttle.recordFailure();
    }
    const msg = await throttle.check();
    expect(msg).toMatch(/^throttled:/);
    expect(Number(msg!.split(':')[1])).toBeGreaterThan(600);
  });
});

describe('clipboard.copied (M7)', () => {
  it('locking clears a copied secret still waiting for its timed clear, and nothing otherwise', async () => {
    vi.useFakeTimers();
    try {
      const clear = vi.fn();
      const clipboard = createClipboardClearer(clear);
      const c = await setup({ clipboard });
      await c.call('vault.create', { masterPassword: 'm' });
      await c.call('vault.lock', {});
      expect(clear).not.toHaveBeenCalled(); // nothing copied: the user's clipboard is left alone
      await c.call('vault.unlock', { masterPassword: 'm' });
      await c.call('clipboard.copied', { seconds: 30 });
      await c.call('vault.lock', {});
      expect(clear).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(clear).toHaveBeenCalledTimes(1); // the timer was cancelled, no second clear
    } finally {
      vi.useRealTimers();
    }
  });

  it('schedules a clear after the requested / default seconds', async () => {
    vi.useFakeTimers();
    try {
      const clear = vi.fn();
      const clipboard = createClipboardClearer(clear);
      const c = await setup({ clipboard });
      await c.call('clipboard.copied', { seconds: 10 });
      await vi.advanceTimersByTimeAsync(9000);
      expect(clear).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1500);
      expect(clear).toHaveBeenCalledTimes(1);
      // default comes from settings.clipboardClearSeconds (45)
      await c.call('clipboard.copied', {});
      await vi.advanceTimersByTimeAsync(44_000);
      expect(clear).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(clear).toHaveBeenCalledTimes(2);
      // flush (alarm path) clears immediately and cancels the timer
      await c.call('clipboard.copied', { seconds: 30 });
      clipboard.flush();
      expect(clear).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(40_000);
      expect(clear).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is not callable by content scripts', async () => {
    const c = await setup();
    const r = await c.call('clipboard.copied', {}, { kind: 'content', origin: 'https://example.com' });
    expect(r.error).toBe('not authorized');
  });
});

describe('passkey consent wiring (H2)', () => {
  const content: SenderContext = { kind: 'content', origin: 'https://example.com', tabId: 1 };
  const createOpts = {
    rp: { id: 'example.com', name: 'Example' },
    user: { id: 'dXNlcg', name: 'alice', displayName: 'Alice' },
    challenge: 'AAAA',
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
  };

  it('denied consent => declined and nothing stored', async () => {
    const asked: ConsentRequest[] = [];
    const c = await setup({
      requestConsent: async (r) => (asked.push(r), { id: r.id, approved: false, verified: false } as ConsentResult),
    });
    await c.call('vault.create', { masterPassword: 'm' });
    const r = await c.call('passkey.create', { origin: 'https://spoof.test', options: createOpts }, content);
    expect(r).toEqual({ ok: false, error: 'declined' });
    expect(asked[0]).toMatchObject({ kind: 'create', rpId: 'example.com', origin: 'https://example.com' });
    expect((await c.call('items.list', {})).items).toHaveLength(0);
  });

  it('approved consent => credential created, then get is consented and signed', async () => {
    const asked: ConsentRequest[] = [];
    const c = await setup({
      requestConsent: async (r) => (asked.push(r), { id: r.id, approved: true, verified: true }),
    });
    await c.call('vault.create', { masterPassword: 'm' });
    const created = await c.call('passkey.create', { origin: 'x', options: createOpts }, content);
    expect(created.ok).toBe(true);
    const got = await c.call(
      'passkey.get',
      { origin: 'x', options: { challenge: 'AAAA', rpId: 'example.com' } },
      content,
    );
    expect(got.ok).toBe(true);
    expect(asked.map((a) => a.kind)).toEqual(['create', 'get']);
  });

  it('get with no matching credential declines without prompting', async () => {
    const ask = vi.fn();
    const c = await setup({ requestConsent: ask });
    await c.call('vault.create', { masterPassword: 'm' });
    const r = await c.call('passkey.get', { origin: 'x', options: { challenge: 'AAAA', rpId: 'example.com' } }, content);
    expect(r).toEqual({ ok: false, error: 'declined' });
    expect(ask).not.toHaveBeenCalled();
  });
});

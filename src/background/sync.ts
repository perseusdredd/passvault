/**
 * Sync orchestration. Device-bound credentials live ONLY in chrome.storage.local['pv:sync']
 * (never in settings, never in the synced blob, never logged). Status (timestamps/errors,
 * no secrets) lives under 'pv:sync-status'.
 */
import { SyncClient, SyncError } from '@core/sync';
import type { SyncConfig } from '@core/sync';
import type { VaultStore } from '@core/vault/types';
import type { Settings } from '@core/models/settings';
import { announce, SYNCED_CHANNEL, type RpcRes } from '@/lib/rpc';
import { chromeKv, type Kv } from './kv';

export const SYNC_ALARM = 'passvault-sync';
export const SYNC_CREDS_KEY = 'pv:sync';
export const SYNC_STATUS_KEY = 'pv:sync-status';
export const SYNC_DEBOUNCE_MS = 3000;

export type SyncCreds = SyncConfig;
interface StoredStatus {
  lastSyncAt?: number;
  lastError?: string;
}

/** The slice of SyncClient the service needs (lets tests inject a fake). */
export interface SyncClientLike {
  configure(cfg: SyncConfig): void;
  sync(store: VaultStore): Promise<unknown>;
  pushLocal?(store: VaultStore): Promise<boolean>;
  subscribe?(onChange: (version: number) => void, onEnd: () => void): () => void;
}

export interface SyncDeps {
  store: VaultStore;
  getSettings: () => Promise<Settings>;
  /** persist a settings.sync patch and notify (lifecycle re-arms alarms) */
  patchSync: (patch: Partial<Settings['sync']>) => Promise<void>;
  kv?: Kv;
  createClient?: () => SyncClientLike;
  registerAccount?: (serverUrl: string) => Promise<{ accountId: string; token: string }>;
  now?: () => number;
  debounceMs?: number;
}

export interface SyncService {
  status(): Promise<RpcRes<'sync.status'>>;
  register(serverUrl: string): Promise<RpcRes<'sync.register'>>;
  link(serverUrl: string, accountId: string, token: string): Promise<RpcRes<'sync.link'>>;
  now(): Promise<RpcRes<'sync.now'>>;
  /** server version the last successful sync left behind (0 = none since start) */
  version(): number;
  disable(): Promise<void>;
  /** drop the stored login and status (local vault untouched) */
  forget(): Promise<void>;
  /** debounced sync after a local change (no-op unless enabled && unlocked) */
  schedule(): void;
  /** the vault was just locked: upload a change that was still waiting for its debounce */
  flush(): Promise<void>;
  /** (re)create or clear the periodic alarm from settings */
  rearm(): Promise<void>;
  onAlarm(name: string): void;
}

/** https only (http allowed for loopback dev). Returns normalized URL or null. */
export function normalizeServerUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    const loopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && loopback))) return null;
    if (u.username || u.password || u.search || u.hash) return null;
    return u.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function errorText(e: unknown): string {
  if (e instanceof SyncError) return `${e.message} (${e.status})`; // fixed strings, no secrets
  // the master password changed on another device: same way out as a refused login, so the same code
  if (e instanceof Error && e.message === 'remote blob belongs to a different account') return 'account key changed (401)';
  const name = e instanceof Error ? e.name : '';
  if (name === 'QuotaExceededError') return 'storage-full';
  return ['TypeError', 'AbortError', 'TimeoutError'].includes(name) ? 'network' : 'sync error'; // fetch fails with a TypeError
}

export function pollMinutes(pollSeconds: number): number {
  return Math.max(1, Math.round((Number.isFinite(pollSeconds) ? pollSeconds : 60) / 60));
}

export function createSyncService(deps: SyncDeps): SyncService {
  const kv = deps.kv ?? chromeKv('local');
  const clock = deps.now ?? Date.now;
  const createClient = deps.createClient ?? (() => new SyncClient());
  const registerAccount = deps.registerAccount ?? ((u: string) => SyncClient.register(u));
  const debounceMs = deps.debounceMs ?? SYNC_DEBOUNCE_MS;
  let running: Promise<RpcRes<'sync.now'>> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let version = 0;
  let dirty = false; // a local change no sync has picked up yet
  let client: SyncClientLike | null = null; // kept: it remembers what the server already has

  let unsubscribe: (() => void) | null = null;

  const unlocked = () => deps.store.state().state === 'unlocked';

  const loadCreds = async (): Promise<SyncCreds | null> => {
    const c = await kv.get<Partial<SyncCreds>>(SYNC_CREDS_KEY);
    if (!c || typeof c.serverUrl !== 'string' || typeof c.accountId !== 'string' || typeof c.token !== 'string') return null;
    return { serverUrl: c.serverUrl, accountId: c.accountId, token: c.token };
  };

  const setStatus = async (patch: StoredStatus & { clearError?: boolean }): Promise<void> => {
    const cur = (await kv.get<StoredStatus>(SYNC_STATUS_KEY)) ?? {};
    const next: StoredStatus = { ...cur };
    if (patch.lastSyncAt !== undefined) next.lastSyncAt = patch.lastSyncAt;
    if (patch.clearError) delete next.lastError;
    if (patch.lastError !== undefined) next.lastError = patch.lastError;
    await kv.set(SYNC_STATUS_KEY, next);
  };

  const stopListening = () => {
    unsubscribe?.();
    unsubscribe = null;
  };

  /** The server says when another device uploaded. A lost stream is opened again by the next periodic sync. */
  const listen = () => {
    if (unsubscribe || !client?.subscribe) return;
    const stop = client.subscribe((v) => {
      // our own upload is announced too, before its answer arrives: look again once the running sync is done
      void (running ?? Promise.resolve()).catch(() => {}).then(() => {
        if (!unlocked()) stopListening();
        else if (v > version) return service.now();
      });
    }, () => { if (unsubscribe === stop) unsubscribe = null; });
    unsubscribe = stop;
  };

  async function runSync(): Promise<RpcRes<'sync.now'>> {
    if (!unlocked()) return { ok: false, error: 'locked' };
    const creds = await loadCreds();
    if (!creds) return { ok: false, error: 'not configured' };
    dirty = false;
    try {
      client ??= createClient();
      client.configure(creds);
      const r = (await client.sync(deps.store)) as { version?: number; merged?: boolean } | undefined;
      version = r?.version ?? 0;
      if (r?.merged) announce(SYNCED_CHANNEL);
      await setStatus({ lastSyncAt: clock(), clearError: true });
      if (unlocked() && (await deps.getSettings()).sync.enabled) listen();
      return { ok: true };
    } catch (e) {
      dirty = true;
      if (!unlocked()) return { ok: false, error: 'locked' }; // locked half-way: not a sync problem to show
      const msg = errorText(e);
      await setStatus({ lastError: msg });
      return { ok: false, error: msg };
    }
  }

  const service: SyncService = {
    async status() {
      const [s, creds, st] = await Promise.all([
        deps.getSettings(),
        loadCreds(),
        kv.get<StoredStatus>(SYNC_STATUS_KEY),
      ]);
      const out: RpcRes<'sync.status'> = { enabled: s.sync.enabled, configured: creds !== null };
      if (st?.lastSyncAt !== undefined) out.lastSyncAt = st.lastSyncAt;
      if (st?.lastError !== undefined) out.lastError = st.lastError;
      return out;
    },

    async register(serverUrl) {
      const url = normalizeServerUrl(serverUrl);
      if (!url) return { ok: false, error: 'invalid server url' };
      try {
        const { accountId, token } = await registerAccount(url);
        await kv.set(SYNC_CREDS_KEY, { serverUrl: url, accountId, token } satisfies SyncCreds);
        stopListening();
        await setStatus({ clearError: true });
        await deps.patchSync({ enabled: true, serverUrl: url });
        return { ok: true, accountId, token };
      } catch (e) {
        return { ok: false, error: errorText(e) };
      }
    },

    async link(serverUrl, accountId, token) {
      const url = normalizeServerUrl(serverUrl);
      if (!url) return { ok: false, error: 'invalid server url' };
      if (
        typeof accountId !== 'string' || !accountId || accountId.length > 256 ||
        typeof token !== 'string' || !token || token.length > 1024
      ) {
        return { ok: false, error: 'invalid credentials' };
      }
      await kv.set(SYNC_CREDS_KEY, { serverUrl: url, accountId, token } satisfies SyncCreds);
      stopListening(); // it may belong to another account
      await setStatus({ clearError: true });
      await deps.patchSync({ enabled: true, serverUrl: url });
      return { ok: true };
    },

    now() {
      if (!running) {
        running = runSync().finally(() => {
          running = null;
        });
      }
      return running;
    },

    version: () => version,

    async disable() {
      if (timer) clearTimeout(timer);
      timer = null;
      stopListening();
      await deps.patchSync({ enabled: false });
    },

    async forget() {
      stopListening();
      client = null;
      await kv.remove(SYNC_CREDS_KEY);
      await kv.remove(SYNC_STATUS_KEY);
    },

    schedule() {
      dirty = true;
      void (async () => {
        const s = await deps.getSettings();
        if (!s.sync.enabled || !unlocked()) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          // a sync that is already on its way may have read the vault before this change
          void (running ?? Promise.resolve()).catch(() => {}).then(() => service.now());
        }, debounceMs);
      })().catch(() => {});
    },

    async flush() {
      if (timer) clearTimeout(timer);
      timer = null;
      await running?.catch(() => {});
      if (!unlocked()) stopListening();
      if (!dirty || !client?.pushLocal || unlocked()) return;
      try {
        const creds = await loadCreds();
        if (!creds || !(await deps.getSettings()).sync.enabled) return;
        client.configure(creds);
        if (!(await client.pushLocal(deps.store))) return;
        dirty = false;
        await setStatus({ lastSyncAt: clock(), clearError: true });
      } catch {
        /* offline: the sync after the next unlock takes it */
      }
    },

    async rearm() {
      if (typeof chrome === 'undefined' || !chrome.alarms) return;
      const s = await deps.getSettings();
      if (!s.sync.enabled) {
        await chrome.alarms.clear(SYNC_ALARM);
        return;
      }
      const period = pollMinutes(s.sync.pollSeconds);
      const existing = await chrome.alarms.get(SYNC_ALARM);
      if (existing?.periodInMinutes === period) return;
      chrome.alarms.create(SYNC_ALARM, { delayInMinutes: period, periodInMinutes: period });
    },

    onAlarm(name) {
      if (name !== SYNC_ALARM) return;
      void (async () => {
        const s = await deps.getSettings();
        if (s.sync.enabled && unlocked()) await service.now();
      })().catch(() => {});
    },
  };
  return service;
}

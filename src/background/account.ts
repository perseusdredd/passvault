/**
 * Email account on the PassVault server: sign up (connect this vault), sign in on a new device
 * (adopt the account's vault with the Secret Key), and keep the server login in step with a
 * master-password change. The server only ever receives the derived auth key, never the
 * master password, Secret Key or account key.
 */
import { cryptoEngine } from '@core/crypto/engine';
import type { KdfParams } from '@core/crypto/types';
import { SyncClient } from '@core/sync/client';
import type { AccountBlob, VaultStore } from '@core/vault/types';
import { normalizeServerUrl, type SyncService } from './sync';

export const ACCOUNT_KEY = 'pv:account';
export const DEFAULT_SERVER_URL = 'https://vault.numanbayram.com';

interface AccountInfo {
  email: string;
  serverUrl: string;
  accountId: string;
}

export type AccountResult = { ok: true } | { ok: false; error: string };

interface Deps {
  store: VaultStore;
  sync: SyncService;
  fetchFn: typeof fetch;
  /** the normal unlock path (throttle, quick-unlock hooks, sync scheduling) */
  unlock(masterPassword: string): Promise<{ ok: boolean; error?: string }>;
  /** current bearer token for the linked account */
  token(): Promise<string | null>;
}

const emailOk = (e: unknown): e is string => typeof e === 'string' && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
/** Secret Key as shown in the Emergency Kit; tolerate pasted spaces/newlines */
const cleanSecretKey = (s: unknown): string | null => {
  if (typeof s !== 'string') return null;
  const k = s.replace(/\s+/g, '');
  return /^[A-Za-z0-9_-]{20,40}$/.test(k) ? k : null;
};

export function createAccount(deps: Deps) {
  const post = async (url: string, path: string, body: unknown, token?: string): Promise<Response> =>
    deps.fetchFn(`${url}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
  const httpError = (r: Response): string => (r.status === 429 ? 'rate-limited' : r.status === 401 ? 'wrong-credentials' : `server-${r.status}`);
  const net = async <T>(fn: () => Promise<T>): Promise<T | AccountResult> => {
    try {
      return await fn();
    } catch (e) {
      return { ok: false, error: e instanceof Error && e.name === 'QuotaExceededError' ? 'storage-full' : 'network' };
    }
  };
  const save = (info: AccountInfo) => chrome.storage.local.set({ [ACCOUNT_KEY]: info });
  const load = async (): Promise<AccountInfo | null> => {
    const v = ((await chrome.storage.local.get(ACCOUNT_KEY)) as Record<string, AccountInfo | undefined>)[ACCOUNT_KEY];
    return v && typeof v.email === 'string' ? v : null;
  };

  return {
    info: async () => {
      const a = await load();
      return { email: a?.email ?? null, serverUrl: a?.serverUrl ?? DEFAULT_SERVER_URL };
    },

    /** Step 1 of sign-up: the server mails a 6-digit code. */
    async requestCode(serverUrl: string, email: string): Promise<AccountResult> {
      const url = normalizeServerUrl(serverUrl);
      if (!url) return { ok: false, error: 'invalid-server' };
      if (!emailOk(email)) return { ok: false, error: 'invalid-email' };
      return net(async () => {
        const r = await post(url, '/v1/auth/code', { email: email.trim() });
        return r.ok ? { ok: true } : { ok: false, error: httpError(r) };
      });
    },

    /** Step 2 of sign-up: put THIS device's vault on a new account and start syncing. */
    async signup(serverUrl: string, email: string, code: string, masterPassword: string): Promise<AccountResult> {
      const url = normalizeServerUrl(serverUrl);
      if (!url) return { ok: false, error: 'invalid-server' };
      if (!emailOk(email)) return { ok: false, error: 'invalid-email' };
      const auth = await deps.store.authKey(masterPassword);
      if (!auth) return { ok: false, error: 'wrong-password' };
      // the first upload needs the vault open; we hold the (just verified) password anyway
      if (deps.store.state().state === 'locked' && !(await deps.unlock(masterPassword)).ok) return { ok: false, error: 'wrong-password' };
      return net(async () => {
        let r = await post(url, '/v1/auth/register', { email: email.trim(), code, kdf: auth.kdf, authKey: auth.authKey }).catch(() => null);
        if (!r || r.status === 400 || r.status === 409) {
          // an earlier answer may have got lost after the server made the account: only this vault can sign in to that one
          const mine = await post(url, '/v1/auth/login', { email: email.trim(), authKey: auth.authKey });
          if (mine.ok) r = mine;
          else if (!r) return { ok: false, error: 'network' };
        }
        if (r.status === 400) return { ok: false, error: ((await r.json()) as { error?: string }).error === 'invalid code' ? 'invalid-code' : 'invalid' };
        if (r.status === 409) return { ok: false, error: 'email-taken' };
        if (!r.ok) return { ok: false, error: httpError(r) };
        const { accountId, token } = (await r.json()) as { accountId: string; token: string };
        await deps.sync.link(url, accountId, token);
        await save({ email: email.trim().toLowerCase(), serverUrl: url, accountId });
        const s = await deps.sync.now();
        return s.ok ? { ok: true } : { ok: false, error: 'first-sync-failed' };
      });
    },

    /** Sign in on a device with no vault (or an empty one): download the account's vault and unlock it. */
    async login(serverUrl: string, email: string, masterPassword: string, secretKey: string): Promise<AccountResult> {
      const url = normalizeServerUrl(serverUrl);
      if (!url) return { ok: false, error: 'invalid-server' };
      if (!emailOk(email)) return { ok: false, error: 'invalid-email' };
      const sk = cleanSecretKey(secretKey);
      if (!sk) return { ok: false, error: 'invalid-secret-key' };
      const st = deps.store.state();
      if (st.state !== 'uninitialized' && st.itemCount > 0) return { ok: false, error: 'local-vault-not-empty' };
      return net(async () => {
        const pre = await post(url, '/v1/auth/prelogin', { email: email.trim() });
        if (!pre.ok) return { ok: false, error: httpError(pre) };
        const { kdf } = (await pre.json()) as { kdf: KdfParams };
        const authKey = await cryptoEngine.deriveAuthKey(masterPassword, sk, kdf);
        const r = await post(url, '/v1/auth/login', { email: email.trim(), authKey });
        if (!r.ok) return { ok: false, error: httpError(r) };
        const { accountId, token } = (await r.json()) as { accountId: string; token: string };
        const client = new SyncClient(deps.fetchFn);
        client.configure({ serverUrl: url, accountId, token });
        const remote = await client.pull();
        if (!remote) return { ok: false, error: 'empty-account' };
        if (!(await deps.store.adopt(remote.blob, sk, masterPassword))) return { ok: false, error: 'wrong-credentials' };
        await chrome.storage.local.remove('pv:quick'); // sealed with the replaced vault's password
        const u = await deps.unlock(masterPassword);
        if (!u.ok) return { ok: false, error: 'wrong-credentials' };
        await deps.sync.link(url, accountId, token);
        await save({ email: email.trim().toLowerCase(), serverUrl: url, accountId });
        return { ok: true };
      });
    },

    /**
     * This device's server login stopped working (401), usually because the master password was changed
     * on another device. Sign in again with the current password: the unlocked local vault is re-wrapped
     * under the server copy's key and then merged by a normal sync, so local items are kept.
     */
    async relogin(masterPassword: string): Promise<AccountResult> {
      const a = await load();
      if (!a) return { ok: false, error: 'not-linked' };
      if (typeof masterPassword !== 'string' || !masterPassword) return { ok: false, error: 'wrong-credentials' };
      if (deps.store.state().state !== 'unlocked') return { ok: false, error: 'locked' };
      return net(async () => {
        const pre = await post(a.serverUrl, '/v1/auth/prelogin', { email: a.email });
        if (!pre.ok) return { ok: false, error: httpError(pre) };
        const { kdf } = (await pre.json()) as { kdf: KdfParams };
        const authKey = await deps.store.remoteAuthKey(masterPassword, kdf);
        if (!authKey) return { ok: false, error: 'wrong-credentials' };
        const r = await post(a.serverUrl, '/v1/auth/login', { email: a.email, authKey });
        if (!r.ok) return { ok: false, error: httpError(r) };
        const { accountId, token } = (await r.json()) as { accountId: string; token: string };
        if (accountId !== a.accountId) return { ok: false, error: 'wrong-credentials' };
        const client = new SyncClient(deps.fetchFn);
        client.configure({ serverUrl: a.serverUrl, accountId, token });
        const remote = await client.pull();
        const salt = (await deps.store.exportBlob())?.kdf.salt;
        if (remote && !(await deps.store.followRemoteKey(masterPassword, remote.blob))) return { ok: false, error: 'wrong-credentials' };
        // quick unlock holds the password this device used until now
        if (remote && remote.blob.kdf.salt !== salt) await chrome.storage.local.remove('pv:quick');
        const linked = await deps.sync.link(a.serverUrl, accountId, token);
        if (!linked.ok) return { ok: false, error: 'rekey-failed' };
        await deps.sync.now();
        return { ok: true };
      });
    },

    /** Sign every other device out of the account (lost phone). This device stays signed in. */
    async signOutOthers(): Promise<{ ok: true; removed: number } | { ok: false; error: string }> {
      const a = await load();
      const token = await deps.token();
      if (!a || !token) return { ok: false, error: 'not-linked' };
      try {
        const r = await post(a.serverUrl, '/v1/auth/logout-others', { accountId: a.accountId }, token);
        if (!r.ok) return { ok: false, error: httpError(r) };
        const { removed } = (await r.json()) as { removed?: unknown };
        return { ok: true, removed: typeof removed === 'number' ? removed : 0 };
      } catch {
        return { ok: false, error: 'network' };
      }
    },

    /** Forget this device's sync login (keeps the local vault and the account email for a later relogin). */
    async signOutSync(): Promise<void> {
      // end the session on the server too (a shared computer keeps no working login); best effort
      const a = await load();
      const token = await deps.token();
      if (a && token) await post(a.serverUrl, '/v1/auth/logout', { accountId: a.accountId }, token).catch(() => undefined);
      await deps.sync.disable();
      await deps.sync.forget();
    },

    linked: async () => (await load()) !== null,

    /** Linked to an email account and signed in to sync on this device. */
    signedIn: async () => (await load()) !== null && (await deps.token()) !== null,

    /**
     * Put the re-keyed vault and the login that goes with it on the server, over `version` (what the caller
     * just merged). Throws when the server kept the old pair, so the caller keeps the old password; 'rekey-unknown'
     * when nobody can tell, 'server-old' for a server without this endpoint (two separate calls could leave an
     * account that no password opens). Other devices must sign in again.
     */
    async rekey(blob: AccountBlob, authKey: string, version: number): Promise<void> {
      const a = await load();
      const token = await deps.token();
      if (!a || !token) throw new Error('not-linked');
      const client = new SyncClient(deps.fetchFn);
      client.configure({ serverUrl: a.serverUrl, accountId: a.accountId, token });
      const body = { kdf: blob.kdf, authKey, blob: JSON.stringify(blob), version };
      const r = await post(a.serverUrl, `/v1/accounts/${encodeURIComponent(a.accountId)}/rekey`, body, token).catch(() => null);
      if (!r || r.status >= 500) {
        // the answer got lost, or a proxy answered for the server: the server copy tells whether the change was made
        const now = await client.pull().catch(() => { throw new Error('rekey-unknown'); });
        if (now?.blob.kdf.salt === blob.kdf.salt) return;
        throw new Error('rekey not made');
      }
      if (r.status === 404) throw new Error('server-old');
      if (!r.ok) throw new Error(`rekey refused (${r.status})`);
    },
  };
}

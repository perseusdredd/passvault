import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cryptoEngine } from '@core/crypto/engine';
import { MemStorage } from '@core/vault/memStorage';
import { PassVaultStore } from '@core/vault/store';
import type { VaultItem } from '@core/models/item';
import type { RpcMethod, RpcReq } from '@/lib/rpc';
import { startServer, type StartedServer } from '../../server/index';
import { createHandlers } from './handlers';
import { dispatch } from './router';
import { SYNC_CREDS_KEY } from './sync';

// pbkdf2 at the server's minimum keeps the test fast while passing its KDF validation
const kdf = () => ({ ...cryptoEngine.newKdfParams(), algo: 'pbkdf2' as const, iterations: 100_000 });

let srv: StartedServer;
let url: string;
const mails: Array<{ email: string; code: string }> = [];
beforeAll(async () => {
  srv = await startServer(0, {
    anonymousAccounts: false,
    serverSecret: 's',
    mailer: { sendCode: async (email, code) => void mails.push({ email, code }) },
  });
  url = `http://127.0.0.1:${srv.port}`;
});
afterAll(() => srv.close());

/** One device = its own chrome.storage + store + handlers; the global chrome is swapped per call. */
async function device() {
  const data: Record<string, unknown> = {};
  const chromeObj = {
    storage: {
      local: {
        get: async (k: string) => (k in data ? { [k]: structuredClone(data[k]) } : {}),
        set: async (o: Record<string, unknown>) => void Object.assign(data, structuredClone(o)),
        remove: async (k: string) => void delete data[k],
      },
    },
  };
  const use = () => ((globalThis as unknown as { chrome: unknown }).chrome = chromeObj);
  use();
  const store = new PassVaultStore(new MemStorage(), { newKdf: kdf });
  await store.init();
  const handlers = createHandlers({ store });
  const call = <M extends RpcMethod>(method: M, payload: RpcReq<M>) => {
    use();
    return dispatch(handlers, { __passvault: true, method, payload }, { kind: 'extension' }) as Promise<any>;
  };
  return { call, store, data };
}

const login = (title: string): VaultItem => ({
  id: '', type: 'login', title, vaultId: '', tags: [], favorite: false, archived: false, trashed: false, createdAt: 0, updatedAt: 0,
  uris: [{ href: `https://${title}.com`, match: 'domain' }],
  sections: [{ id: 's', fields: [{ id: 'pw', label: 'Password', kind: 'password', value: 'pw-' + title }] }],
});

describe('email account: sign up on one device, sign in on another', () => {
  it('moves the vault through the server and keeps both devices in sync', async () => {
    const a = await device();
    const { secretKey } = await a.call('vault.create', { masterPassword: 'master-A1' });
    await a.call('items.save', { item: login('github') });

    expect(await a.call('account.requestCode', { serverUrl: url, email: 'me@example.com' })).toEqual({ ok: true });
    const code = mails.at(-1)!.code;
    expect((await a.call('account.signup', { serverUrl: url, email: 'me@example.com', code, masterPassword: 'wrong' })).error).toBe('wrong-password');
    expect(await a.call('account.signup', { serverUrl: url, email: 'me@example.com', code, masterPassword: 'master-A1' })).toEqual({ ok: true });
    expect((await a.call('account.info', {})).email).toBe('me@example.com');
    await a.call('vault.lock', {});

    const b = await device();
    expect((await b.call('account.login', { serverUrl: url, email: 'me@example.com', masterPassword: 'master-A1', secretKey: 'A'.repeat(27) })).error).toBe('wrong-credentials');
    expect((await b.call('account.login', { serverUrl: url, email: 'me@example.com', masterPassword: 'master-A1', secretKey: ` ${secretKey}\n` })).ok).toBe(true);
    expect((await b.call('vault.state', {})).state).toBe('unlocked');
    expect((await b.call('items.list', {})).items.map((i: { title: string }) => i.title)).toEqual(['github']);

    await b.call('items.save', { item: login('amazon') });
    expect((await b.call('sync.now', {})).ok).toBe(true);
    await b.call('vault.lock', {});

    await a.call('vault.unlock', { masterPassword: 'master-A1' });
    expect((await a.call('sync.now', {})).ok).toBe(true);
    expect((await a.call('items.list', {})).items.map((i: { title: string }) => i.title).sort()).toEqual(['amazon', 'github']);

    // a password change follows through to the server login
    expect(await a.call('vault.changePassword', { oldPassword: 'master-A1', newPassword: 'master-A2' })).toEqual({ ok: true });
    await a.call('vault.lock', {});
    const c = await device();
    expect((await c.call('account.login', { serverUrl: url, email: 'me@example.com', masterPassword: 'master-A1', secretKey })).error).toBe('wrong-credentials');
    expect((await c.call('account.login', { serverUrl: url, email: 'me@example.com', masterPassword: 'master-A2', secretKey })).ok).toBe(true);

    // b still has the old password and a login the server dropped: its sync now fails with 401
    expect((await b.call('vault.unlock', { masterPassword: 'master-A1' })).ok).toBe(true);
    await b.call('items.save', { item: login('local-only') });
    const failed = await b.call('sync.now', {});
    expect(failed.ok).toBe(false);
    expect(failed.error).toMatch(/\(401\)$/);
    expect((await b.call('sync.status', {})).lastError).toMatch(/\(401\)$/);

    // relogin: wrong password changes nothing, the new one re-keys b and merges both ways
    expect((await b.call('account.relogin', { masterPassword: 'master-A1' })).error).toBe('wrong-credentials');
    expect((await b.call('account.relogin', { masterPassword: 'master-A2' })).ok).toBe(true);
    expect((await b.call('sync.status', {})).lastError).toBeUndefined();
    expect((await b.call('items.list', {})).items.map((i: { title: string }) => i.title).sort()).toEqual(['amazon', 'github', 'local-only']);
    await b.call('vault.lock', {});
    expect((await b.call('vault.unlock', { masterPassword: 'master-A1' })).ok).toBe(false);
    expect((await b.call('vault.unlock', { masterPassword: 'master-A2' })).ok).toBe(true);
    expect((await c.call('sync.now', {})).ok).toBe(true);
    expect((await c.call('items.list', {})).items.map((i: { title: string }) => i.title)).toContain('local-only');

    // lost device: c signs every other device out; b's sync now gets 401 until it signs in again
    expect((await b.call('sync.now', {})).ok).toBe(true);
    const out = await c.call('account.signOutOthers', {});
    expect(out.ok).toBe(true);
    expect(out.removed).toBeGreaterThanOrEqual(1);
    expect((await c.call('sync.now', {})).ok).toBe(true);
    expect((await b.call('sync.now', {})).error).toMatch(/\(401\)$/);
    expect((await b.call('account.relogin', { masterPassword: 'master-A2' })).ok).toBe(true);
    expect((await b.call('sync.now', {})).ok).toBe(true);

    // sign out keeps the vault and the account email, drops the sync login and ends it on the server
    const creds = b.data[SYNC_CREDS_KEY] as { accountId: string; token: string };
    const blobWith = (token: string) => fetch(`${url}/v1/accounts/${creds.accountId}/blob`, { headers: { Authorization: `Bearer ${token}` } });
    expect((await blobWith(creds.token)).status).toBe(200);
    expect(await b.call('account.signOutSync', {})).toEqual({ ok: true });
    expect((await blobWith(creds.token)).status).toBe(401);
    expect((await b.call('sync.status', {})).configured).toBe(false);
    expect((await b.call('account.info', {})).email).toBe('me@example.com');
    expect((await b.call('items.list', {})).items).toHaveLength(3);
  });

  it('never replaces a local vault that has items', async () => {
    const d = await device();
    const { secretKey } = await d.call('vault.create', { masterPassword: 'x' });
    await d.call('items.save', { item: login('local') });
    expect((await d.call('account.login', { serverUrl: url, email: 'me@example.com', masterPassword: 'x', secretKey })).error).toBe('local-vault-not-empty');
  });
});

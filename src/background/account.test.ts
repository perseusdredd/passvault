import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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
    rateLimits: { codesPerHour: 1000, loginsPerMin: 1000, accountsPerHour: 1000 },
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

  it('sign-up whose answer got lost is finished by trying again', async () => {
    const a = await device();
    await a.call('vault.create', { masterPassword: 'm' });
    await a.call('account.requestCode', { serverUrl: url, email: 'lost@example.com' });
    const args = { serverUrl: url, email: 'lost@example.com', code: mails.at(-1)!.code, masterPassword: 'm' };
    const real = globalThis.fetch;
    let down = false;
    globalThis.fetch = (async (u: string, i?: RequestInit) => {
      if (down) throw new TypeError('offline');
      const r = await real(u, i);
      if (String(u).endsWith('/register')) { down = true; throw new TypeError('offline'); }
      return r;
    }) as typeof fetch;
    try {
      expect(await a.call('account.signup', args)).toEqual({ ok: false, error: 'network' });
    } finally { globalThis.fetch = real; }
    // somebody else's vault cannot take the account over this way
    const b = await device();
    await b.call('vault.create', { masterPassword: 'm' });
    expect(await b.call('account.signup', args)).toEqual({ ok: false, error: 'invalid-code' });
    expect(await a.call('account.signup', args)).toEqual({ ok: true });
    expect((await a.call('sync.now', {})).ok).toBe(true);
  });

  it('never replaces a local vault that has items', async () => {
    const d = await device();
    const { secretKey } = await d.call('vault.create', { masterPassword: 'x' });
    await d.call('items.save', { item: login('local') });
    expect((await d.call('account.login', { serverUrl: url, email: 'me@example.com', masterPassword: 'x', secretKey })).error).toBe('local-vault-not-empty');
  });
});

describe('master password change on a synced device', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  /** Answer requests whose "METHOD path" matches; everything else goes to the server. */
  const intercept = (rules: Array<[RegExp, (go: () => Promise<Response>) => Promise<Response>]>) => {
    globalThis.fetch = (input, init) => {
      const go = () => realFetch(input, init);
      const key = `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`;
      return rules.find(([re]) => re.test(key))?.[1](go) ?? go();
    };
  };
  const offline = async (): Promise<Response> => { throw new TypeError('offline'); };
  const change = { oldPassword: 'old', newPassword: 'new' };

  /** A signed-up device, plus what the server accepts as login right now. */
  async function signedUp(email: string) {
    const a = await device();
    const { secretKey } = await a.call('vault.create', { masterPassword: 'old' });
    await a.call('items.save', { item: login('github') });
    await a.call('account.requestCode', { serverUrl: url, email });
    expect((await a.call('account.signup', { serverUrl: url, email, code: mails.at(-1)!.code, masterPassword: 'old' })).ok).toBe(true);
    const opensWith = async (masterPassword: string) =>
      (await (await device()).call('account.login', { serverUrl: url, email, masterPassword, secretKey })).ok as boolean;
    const unlocksWith = async (masterPassword: string) => {
      await a.call('vault.lock', {});
      return (await a.call('vault.unlock', { masterPassword })).ok as boolean;
    };
    return { ...a, secretKey, opensWith, unlocksWith };
  }

  it('changes nothing anywhere while the server cannot be reached', async () => {
    const a = await signedUp('offline@example.com');
    intercept([[/./, offline]]);
    expect(await a.call('vault.changePassword', change)).toEqual({ ok: false, error: 'sync-first' });
    intercept([[/rekey$/, offline]]); // sync works, the change itself does not get through
    expect(await a.call('vault.changePassword', change)).toEqual({ ok: false, error: 'sync-first' });
    globalThis.fetch = realFetch;
    expect(await a.unlocksWith('old')).toBe(true);
    expect(await a.opensWith('old')).toBe(true);
  });

  it('follows the server when the change went through but the answer was lost', async () => {
    const a = await signedUp('lost-answer@example.com');
    intercept([[/rekey$/, async (go) => { await go(); return offline(); }]]);
    expect(await a.call('vault.changePassword', change)).toEqual({ ok: true });
    expect(await a.unlocksWith('new')).toBe(true);
    expect((await a.call('sync.now', {})).ok).toBe(true);
    expect(await a.opensWith('new')).toBe(true);
  });

  it('follows the server when a proxy answers 502 after the change', async () => {
    const a = await signedUp('proxy@example.com');
    intercept([[/rekey$/, async (go) => { await go(); return new Response('bad gateway', { status: 502 }); }]]);
    expect(await a.call('vault.changePassword', change)).toEqual({ ok: true });
    expect(await a.unlocksWith('new')).toBe(true);
    expect(await a.opensWith('new')).toBe(true);
    // and when the server never saw it, nothing changed
    const b = await signedUp('proxy2@example.com');
    intercept([[/rekey$/, async () => new Response('bad gateway', { status: 502 })]]);
    expect(await b.call('vault.changePassword', change)).toEqual({ ok: false, error: 'sync-first' });
    expect(await b.opensWith('old')).toBe(true);
  });

  it('merges what another device saved in between, then changes', async () => {
    const a = await signedUp('race@example.com');
    const b = await device();

    expect((await b.call('account.login', { serverUrl: url, email: 'race@example.com', masterPassword: 'old', secretKey: a.secretKey })).ok).toBe(true);
    await b.call('items.save', { item: login('from-b') });
    let once = true;
    intercept([[/rekey$/, async (go) => {
      if (once) { once = false; expect((await b.call('sync.now', {})).ok).toBe(true); await a.call('vault.state', {}); }
      return go();
    }]]);
    expect(await a.call('vault.changePassword', change)).toEqual({ ok: true });
    expect((await a.call('items.list', {})).items.map((i: { title: string }) => i.title).sort()).toEqual(['from-b', 'github']);
    // b finds the vault under a new key and is asked to sign in again
    expect((await b.call('sync.now', {})).error).toMatch(/\(401\)$/);
  });

  it('says so when the connection dies mid-change; the new password then signs this device in again', async () => {
    const a = await signedUp('unknown@example.com');
    let gone = false;
    intercept([[/rekey$/, async (go) => { await go(); gone = true; return offline(); }], [/./, (go) => (gone ? offline() : go())]]);
    expect(await a.call('vault.changePassword', change)).toEqual({ ok: false, error: 'rekey-unknown' });
    globalThis.fetch = realFetch;
    expect((await a.call('sync.now', {})).error).toMatch(/\(401\)$/);
    expect(await a.call('account.relogin', { masterPassword: 'new' })).toEqual({ ok: true });
    expect((await a.call('sync.now', {})).ok).toBe(true);
    expect(await a.unlocksWith('new')).toBe(true);
  });

  it('the server took the new password but this disk refuses it: says so, and the new one signs in again', async () => {
    const a = await signedUp('disk-full@example.com');
    const storage = (a.store as unknown as { storage: MemStorage }).storage;
    const save = storage.saveBlob.bind(storage);
    intercept([[/rekey$/, async (go) => { storage.saveBlob = async () => { throw new Error('disk full'); }; return go(); }]]);
    expect(await a.call('vault.changePassword', change)).toEqual({ ok: false, error: 'changed-on-server' });
    storage.saveBlob = save;
    expect(await a.call('account.relogin', { masterPassword: 'new' })).toEqual({ ok: true });
    expect(await a.unlocksWith('new')).toBe(true);
  });

  it('a server without the endpoint changes nothing', async () => {
    const a = await signedUp('old-server@example.com');
    intercept([[/accounts.*rekey$/, async () => new Response('{}', { status: 404 })]]);
    expect(await a.call('vault.changePassword', change)).toEqual({ ok: false, error: 'server-old' });
    globalThis.fetch = realFetch;
    expect(await a.unlocksWith('old')).toBe(true);
    expect(await a.opensWith('old')).toBe(true);
  });

  it('signed out of sync: only this device changes, and it says so', async () => {
    const a = await signedUp('signed-out@example.com');
    await a.call('account.signOutSync', {});
    expect(await a.call('vault.changePassword', change)).toEqual({ ok: true, error: 'account-rekey-failed' });
    expect(await a.unlocksWith('new')).toBe(true);
    expect(await a.opensWith('old')).toBe(true);
  });

  it('a wrong password on a new device leaves that device empty, so the next try works', async () => {
    const a = await signedUp('half@example.com');

    const b = await device();
    const signIn = (masterPassword: string) => b.call('account.login', { serverUrl: url, email: 'half@example.com', masterPassword, secretKey: a.secretKey });
    expect((await signIn('nope')).error).toBe('wrong-credentials');
    expect((await b.call('vault.state', {})).state).toBe('uninitialized');
    expect((await signIn('old')).ok).toBe(true);
  });
});

import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthStore } from '../../../server/auth';
import { BlobStore } from '../../../server/store';
import { MAX_PUSH_CHARS } from './client';
import { startServer, type StartedServer } from '../../../server/index';

let srv: StartedServer;
let base: string;
const mails: Array<{ email: string; code: string }> = [];

beforeAll(async () => {
  srv = await startServer(0, {
    serverSecret: 'test-secret',
    anonymousAccounts: false,
    mailer: { sendCode: async (email, code) => void mails.push({ email, code }) },
    rateLimits: { codesPerHour: 1000, loginsPerMin: 1000, accountsPerHour: 1000 },
  });
  base = `http://127.0.0.1:${srv.port}`;
});
afterAll(async () => {
  await srv.close();
});

const post = (path: string, body: unknown, token?: string) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
const kdf = { algo: 'argon2id', salt: 'c2FsdHNhbHRzYWx0c2FsdA==', memoryKiB: 65536, iterations: 3, parallelism: 1, keyLen: 32 };
const authKey = 'A'.repeat(43);

async function signup(email: string): Promise<{ accountId: string; token: string }> {
  expect((await post('/v1/auth/code', { email })).status).toBe(200);
  const code = mails.filter((m) => m.email === email.toLowerCase()).at(-1)!.code;
  const r = await post('/v1/auth/register', { email, code, kdf, authKey });
  expect(r.status).toBe(201);
  return (await r.json()) as { accountId: string; token: string };
}

describe('email accounts', () => {
  it('signs up with a mailed code, logs in on a second device, and both sessions sync', async () => {
    const a = await signup('Duru@Example.com');
    const pre = (await (await post('/v1/auth/prelogin', { email: 'duru@example.com' })).json()) as { kdf: typeof kdf };
    expect(pre.kdf).toEqual(kdf);

    const login = await post('/v1/auth/login', { email: ' duru@example.com ', authKey });
    expect(login.status).toBe(200);
    const b = (await login.json()) as { accountId: string; token: string };
    expect(b.accountId).toBe(a.accountId);
    expect(b.token).not.toBe(a.token);

    const put = await fetch(`${base}/v1/accounts/${a.accountId}/blob`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${a.token}`, 'If-Match': '0', 'Content-Type': 'application/json' },
      body: JSON.stringify({ blob: 'ciphertext' }),
    });
    expect(put.status).toBe(200);
    const got = await fetch(`${base}/v1/accounts/${b.accountId}/blob`, { headers: { Authorization: `Bearer ${b.token}` } });
    expect(((await got.json()) as { blob: string }).blob).toBe('ciphertext');
  });

  it('rejects a wrong auth key and gives unknown emails believable, stable kdf params', async () => {
    await signup('x@example.com');
    expect((await post('/v1/auth/login', { email: 'x@example.com', authKey: 'B'.repeat(43) })).status).toBe(401);
    expect((await post('/v1/auth/login', { email: 'nobody@example.com', authKey })).status).toBe(401);
    const k1 = ((await (await post('/v1/auth/prelogin', { email: 'nobody@example.com' })).json()) as { kdf: typeof kdf }).kdf;
    const k2 = ((await (await post('/v1/auth/prelogin', { email: 'nobody@example.com' })).json()) as { kdf: typeof kdf }).kdf;
    expect(k1).toEqual(k2);
    expect(Object.keys(k1).sort()).toEqual(Object.keys(kdf).sort());
    expect(k1.salt).toMatch(/^[A-Za-z0-9_-]{22}$/); // client b64decode accepts only base64url
  });

  it('burns the code after 5 wrong tries, refuses taken emails, and no anonymous accounts', async () => {
    await post('/v1/auth/code', { email: 'y@example.com' });
    for (let i = 0; i < 5; i++) expect((await post('/v1/auth/register', { email: 'y@example.com', code: '000000x', kdf, authKey })).status).toBe(400);
    const real = mails.filter((m) => m.email === 'y@example.com').at(-1)!.code;
    expect((await post('/v1/auth/register', { email: 'y@example.com', code: real, kdf, authKey })).status).toBe(400);

    const before = mails.length;
    await post('/v1/auth/code', { email: 'x@example.com' }); // already registered: no mail, same reply
    expect(mails.length).toBe(before);
    expect((await fetch(`${base}/v1/accounts`, { method: 'POST' })).status).toBe(403);
    expect((await post('/v1/auth/register', { email: 'z@example.com', code: '123456', kdf: { ...kdf, memoryKiB: 9e9 }, authKey })).status).toBe(400);
  });

  it('rekey changes the password and signs out other devices; logout ends a session', async () => {
    const a = await signup('r@example.com');
    const other = (await (await post('/v1/auth/login', { email: 'r@example.com', authKey })).json()) as { token: string };
    const newKey = 'C'.repeat(43);
    expect((await post('/v1/auth/rekey', { email: 'r@example.com', accountId: a.accountId, kdf: { ...kdf, salt: 'bmV3c2FsdG5ld3NhbHRuZXc=' }, authKey: newKey }, a.token)).status).toBe(200);
    expect((await post('/v1/auth/login', { email: 'r@example.com', authKey })).status).toBe(401);
    expect((await post('/v1/auth/login', { email: 'r@example.com', authKey: newKey })).status).toBe(200);
    const blobUrl = `${base}/v1/accounts/${a.accountId}/blob`;
    expect((await fetch(blobUrl, { headers: { Authorization: `Bearer ${other.token}` } })).status).toBe(401);
    expect((await post('/v1/auth/logout', { accountId: a.accountId }, a.token)).status).toBe(200);
    expect((await fetch(blobUrl, { headers: { Authorization: `Bearer ${a.token}` } })).status).toBe(401);
  });

  it('one-step rekey changes vault and login together, or neither', async () => {
    const a = await signup('one-step@example.com');
    const login = (key: string) => post('/v1/auth/login', { email: 'one-step@example.com', authKey: key });
    const other = (await (await login(authKey)).json()) as { token: string };
    const newKey = 'D'.repeat(43);
    const rekey = (over: object, token = a.token) =>
      post(`/v1/accounts/${a.accountId}/rekey`, { kdf: { ...kdf, salt: 'bmV3c2FsdG5ld3NhbHRuZXc=' }, authKey: newKey, blob: 'new-vault', version: 0, ...over }, token);
    const blob = (token: string) => fetch(`${base}/v1/accounts/${a.accountId}/blob`, { headers: { Authorization: `Bearer ${token}` } });

    expect((await rekey({}, 'nope')).status).toBe(401);
    expect((await rekey({ authKey: 'short' })).status).toBe(400);
    const stale = await rekey({ version: 7 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ version: 0 });
    expect((await login(authKey)).status).toBe(200); // nothing changed so far
    expect((await blob(a.token)).status).toBe(404);

    const ok = await rekey({});
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ version: 1 });
    expect(await (await blob(a.token)).json()).toMatchObject({ blob: 'new-vault', version: 1 });
    expect((await blob(other.token)).status).toBe(401);
    expect((await login(authKey)).status).toBe(401);
    expect((await login(newKey)).status).toBe(200);
  });

  it('answers 413 to a vault over the limit instead of dropping the connection', async () => {
    const a = await signup('big@example.com');
    const r = await fetch(`${base}/v1/accounts/${a.accountId}/blob`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${a.token}`, 'If-Match': '0', 'Content-Type': 'application/json' },
      body: JSON.stringify({ blob: 'x'.repeat(MAX_PUSH_CHARS) }),
    });
    expect(r.status).toBe(413);
  });
});

describe('a write that fails', () => {
  it('leaves vault and login as they were', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pv-store-'));
    const store = new BlobStore(join(dir, 'data.json'));
    const users = new AuthStore('s', join(dir, 'users.json'));
    store.createAccount('acc', 'hash');
    store.put('acc', 'v1');
    users.create('u@example.com', 'acc', authKey, kdf as never);

    mkdirSync(join(dir, 'data.json.tmp')); // the disk refuses the new file
    mkdirSync(join(dir, 'users.json.tmp'));
    expect(() => store.put('acc', 'v2')).toThrow();
    expect(store.get('acc')).toMatchObject({ blobJson: 'v1', version: 1 });
    expect(() => users.rekey('acc', 'E'.repeat(43), kdf as never)).toThrow();
    expect(users.verify('u@example.com', authKey)).toBe('acc');

    rmdirSync(join(dir, 'data.json.tmp'));
    rmdirSync(join(dir, 'users.json.tmp'));
    rmSync(dir, { recursive: true });
  });

  it('a password change cut off between the two files is finished at the next start', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pv-crash-'));
    const [dataFile, usersFile] = [join(dir, 'data.json'), join(dir, 'users.json')];
    const store = new BlobStore(dataFile);
    const users = new AuthStore('s', usersFile);
    store.createAccount('acc', '');
    store.addSession('acc', 'phone');
    users.create('u@example.com', 'acc', authKey, kdf as never);
    store.put('acc', 'new-vault', { keepSession: 'pc', login: users.loginRecord('E'.repeat(43), kdf as never) }); // killed here

    for (let start = 0; start < 2; start++) {
      const s = await startServer(0, { serverSecret: 's', dataFile, usersFile });
      const login = (key: string) => fetch(`http://127.0.0.1:${s.port}/v1/auth/login`, { method: 'POST', body: JSON.stringify({ email: 'u@example.com', authKey: key }) });
      expect((await login(authKey)).status).toBe(401);
      expect((await login('E'.repeat(43))).status).toBe(200);
      await s.close();
      expect(readFileSync(dataFile, 'utf8')).not.toContain('"login"'); // done once: it must not undo a later change
    }
    rmSync(dir, { recursive: true });
  });
});

describe('sign out other devices', () => {
  it('keeps only the caller\'s session and refuses strangers', async () => {
    const a = await signup('lost-phone@example.com');
    const b = (await (await post('/v1/auth/login', { email: 'lost-phone@example.com', authKey })).json()) as { accountId: string; token: string };
    const other = await signup('someone-else@example.com');
    const blob = (t: string, id = a.accountId) => fetch(`${base}/v1/accounts/${id}/blob`, { headers: { Authorization: `Bearer ${t}` } });
    expect((await blob(b.token)).status).not.toBe(401);

    expect((await post('/v1/auth/logout-others', { accountId: a.accountId })).status).toBe(401);
    expect((await post('/v1/auth/logout-others', { accountId: a.accountId }, other.token)).status).toBe(401);
    expect((await blob(b.token)).status).not.toBe(401);

    const r = await post('/v1/auth/logout-others', { accountId: a.accountId }, a.token);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, removed: 1 });
    expect((await blob(b.token)).status).toBe(401);
    expect((await blob(a.token)).status).not.toBe(401);
    expect((await blob(other.token, other.accountId)).status).not.toBe(401);
  });
});

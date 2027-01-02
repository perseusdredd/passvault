import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type StartedServer } from '../../../server/index';

// Behind the proxy every request may claim another client IP: the per-email limit must still hold.
let srv: StartedServer;
let base: string;
const mails: Array<{ email: string; code: string }> = [];
beforeAll(async () => {
  srv = await startServer(0, {
    serverSecret: 't', anonymousAccounts: false, trustProxy: true,
    mailer: { sendCode: async (email, code) => void mails.push({ email, code }) },
    rateLimits: { codesPerHour: 1000, loginsPerMin: 1000, accountsPerHour: 1000 },
  });
  base = `http://127.0.0.1:${srv.port}`;
});
afterAll(() => srv.close());

const post = (path: string, body: unknown, ip: string) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) });
const kdf = { algo: 'argon2id', salt: 'c2FsdHNhbHRzYWx0c2FsdA==', memoryKiB: 65536, iterations: 3, parallelism: 1, keyLen: 32 };
const authKey = 'A'.repeat(43);
const wrongKey = 'B'.repeat(43);

describe('the client IP behind a proxy', () => {
  it('is the address the proxy added, not one the client claims', async () => {
    const s = await startServer(0, { serverSecret: 't', trustProxy: true, rateLimits: { loginsPerMin: 2 } });
    const login = (xff: string, n: number) => fetch(`http://127.0.0.1:${s.port}/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': xff }, body: JSON.stringify({ email: `a${n}@example.com`, authKey: wrongKey }),
    }).then((r) => r.status);
    const got = [];
    for (let i = 0; i < 3; i++) got.push(await login(`10.9.9.${i}, 203.0.113.5`, i));
    expect(got).toEqual([401, 401, 429]);
    expect(await login('203.0.113.6', 4)).toBe(401);
    s.close();
  });
});

describe('login guessing from many IPs', () => {
  it('limits wrong guesses per target email, whatever the source IP, and leaves other accounts alone', async () => {
    for (const email of ['victim@example.com', 'other@example.com']) {
      await post('/v1/auth/code', { email }, '10.0.0.1');
      const code = mails.filter((m) => m.email === email).at(-1)!.code;
      expect((await post('/v1/auth/register', { email, code, kdf, authKey }, '10.0.0.1')).status).toBe(201);
    }
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await post('/v1/auth/login', { email: 'victim@example.com', authKey: wrongKey }, `203.0.113.${i}`)).status);
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
    // the account stays protected for the window, even from a fresh IP with the right key (new-device sign-in waits)
    expect((await post('/v1/auth/login', { email: 'Victim@Example.com ', authKey }, '198.51.100.7')).status).toBe(429);
    // existing sessions are not affected and other accounts still sign in
    expect((await post('/v1/auth/login', { email: 'other@example.com', authKey }, '203.0.113.99')).status).toBe(200);
  });
});

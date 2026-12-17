import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type StartedServer } from '../../../server/index';

let srv: StartedServer;
let base: string;

beforeAll(async () => {
  srv = await startServer(0, { rateLimits: { inboxPerMin: 1000, inboxPerTargetPerMin: 1000, accountsPerHour: 1000, sharesPerMin: 1000 } });
  base = `http://127.0.0.1:${srv.port}`;
});
afterAll(async () => {
  await srv.close();
});

async function register(): Promise<{ accountId: string; token: string }> {
  const r = await fetch(`${base}/v1/accounts`, { method: 'POST' });
  return (await r.json()) as { accountId: string; token: string };
}
const post = (token: string | null, body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
});

describe('pubkey directory + inbox', () => {
  it('publishes, looks up, delivers, reads and acks', async () => {
    const a = await register();
    const b = await register();

    expect((await fetch(`${base}/v1/accounts/${a.accountId}/pubkey`)).status).toBe(404);
    expect((await fetch(`${base}/v1/accounts/${a.accountId}/pubkey`, post(b.token, { publicKey: 'x' }))).status).toBe(401);
    expect((await fetch(`${base}/v1/accounts/${a.accountId}/pubkey`, post(a.token, { publicKey: 'PUB-A' }))).status).toBe(200);
    const got = await fetch(`${base}/v1/accounts/${a.accountId}/pubkey`);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({ publicKey: 'PUB-A' });

    const d = await fetch(`${base}/v1/accounts/${b.accountId}/inbox`, post(null, { from: a.accountId, envelope: 'ENV1' }));
    expect(d.status).toBe(201);
    const { id } = (await d.json()) as { id: string };
    expect(id).toBeTruthy();

    expect((await fetch(`${base}/v1/accounts/${b.accountId}/inbox`)).status).toBe(401);
    expect(
      (await fetch(`${base}/v1/accounts/${b.accountId}/inbox`, { headers: { Authorization: `Bearer ${a.token}` } })).status,
    ).toBe(401);

    const auth = { headers: { Authorization: `Bearer ${b.token}` } };
    const list = (await (await fetch(`${base}/v1/accounts/${b.accountId}/inbox`, auth)).json()) as {
      shares: { id: string; from: string; envelope: string }[];
    };
    expect(list.shares).toEqual([{ id, from: a.accountId, envelope: 'ENV1' }]);

    expect((await fetch(`${base}/v1/accounts/${b.accountId}/inbox/${id}`, { method: 'DELETE' })).status).toBe(401);
    const del = await fetch(`${base}/v1/accounts/${b.accountId}/inbox/${id}`, { method: 'DELETE', ...auth });
    expect(del.status).toBe(200);
    const after = (await (await fetch(`${base}/v1/accounts/${b.accountId}/inbox`, auth)).json()) as { shares: unknown[] };
    expect(after.shares).toEqual([]);
  });

  it('rejects bad delivery', async () => {
    const b = await register();
    const url = `${base}/v1/accounts/${b.accountId}/inbox`;
    expect((await fetch(url, post(null, { from: 'a' }))).status).toBe(400);
    expect((await fetch(url, post(null, { envelope: 'e' }))).status).toBe(400);
    expect((await fetch(`${base}/v1/accounts/nope/inbox`, post(null, { from: 'a', envelope: 'e' }))).status).toBe(404);
  });

  it('caps inbox size', async () => {
    const b = await register();
    const url = `${base}/v1/accounts/${b.accountId}/inbox`;
    for (let i = 0; i < 100; i++) {
      expect((await fetch(url, post(null, { from: 'a', envelope: 'e' }))).status).toBe(201);
    }
    expect((await fetch(url, post(null, { from: 'a', envelope: 'e' }))).status).toBe(429);
  });
});

describe('rate limits (M6)', () => {
  it('returns 429 after the cap on accounts, shares and inbox', async () => {
    const s = await startServer(0, {
      rateLimits: { accountsPerHour: 2, sharesPerMin: 2, inboxPerMin: 2, inboxPerTargetPerMin: 50 },
    });
    const b = `http://127.0.0.1:${s.port}`;
    try {
      const acct = (await (await fetch(`${b}/v1/accounts`, { method: 'POST' })).json()) as { accountId: string };
      expect((await fetch(`${b}/v1/accounts`, { method: 'POST' })).status).toBe(201);
      expect((await fetch(`${b}/v1/accounts`, { method: 'POST' })).status).toBe(429);

      for (let i = 0; i < 2; i++) expect((await fetch(`${b}/v1/shares`, post(null, { envelope: 'e' }))).status).toBe(201);
      expect((await fetch(`${b}/v1/shares`, post(null, { envelope: 'e' }))).status).toBe(429);

      const url = `${b}/v1/accounts/${acct.accountId}/inbox`;
      for (let i = 0; i < 2; i++) expect((await fetch(url, post(null, { from: 'a', envelope: 'e' }))).status).toBe(201);
      expect((await fetch(url, post(null, { from: 'a', envelope: 'e' }))).status).toBe(429);
    } finally {
      await s.close();
    }
  });
});

describe('one-time share burn (L1)', () => {
  it('burns a live share exactly once, even under a race; non-GET is 405', async () => {
    const created = (await (await fetch(`${base}/v1/shares`, post(null, { envelope: 'ENV' }))).json()) as { token: string };
    const url = `${base}/v1/shares/${created.token}`;
    expect((await fetch(url, { method: 'DELETE' })).status).toBe(405);
    const rs = await Promise.all([fetch(url), fetch(url), fetch(url)]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 404, 404]);
    expect((await fetch(url)).status).toBe(404);
  });

  it('does not burn an expired share (404) while a live one burns once', async () => {
    const { ShareStore } = await import('../../../server/store');
    let t = 1000;
    const st = new ShareStore(undefined, () => t);
    st.put('tok', 'ENV', 100);
    t = 2000;
    expect(st.take('tok')).toBeNull();
    t = 1050; // record still present: the expired take did not delete it
    expect(st.take('tok')).toBe('ENV');
    expect(st.take('tok')).toBeNull();
  });
});

describe('CORS origin (L2)', () => {
  it('uses the configured origin', async () => {
    const s = await startServer(0, { corsOrigin: 'chrome-extension://abc' });
    try {
      const r = await fetch(`http://127.0.0.1:${s.port}/v1/accounts/x/pubkey`);
      expect(r.headers.get('access-control-allow-origin')).toBe('chrome-extension://abc');
    } finally {
      await s.close();
    }
  });
});

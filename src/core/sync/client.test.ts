import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cryptoEngine } from '@core/crypto/engine';
import { MemStorage } from '@core/vault/memStorage';
import { PassVaultStore } from '@core/vault/store';
import type { AccountBlob } from '@core/vault/types';
import type { VaultItem } from '@core/models/item';
import { startServer, type StartedServer } from '../../../server/index';
import { SyncClient } from './client';

const fastKdf = () => ({ ...cryptoEngine.newKdfParams(), algo: 'pbkdf2' as const, iterations: 1000 });
const PW = 'sync-test-pw';
const SECRET = 'S3CR3T-PLAINTEXT-MARKER';

function login(title: string): VaultItem {
  return {
    id: '',
    type: 'login',
    title,
    vaultId: '',
    tags: [],
    favorite: false,
    archived: false,
    trashed: false,
    createdAt: 0,
    updatedAt: 0,
    uris: [{ href: 'https://example.com', match: 'domain' }],
    sections: [
      { id: 's', fields: [{ id: 'pw', label: 'Password', kind: 'password', value: SECRET, concealed: true }] },
    ],
  };
}

async function blobOf(s: PassVaultStore): Promise<AccountBlob> {
  const b = await s.exportBlob();
  if (!b) throw new Error('no blob');
  return b;
}

let srv: StartedServer;
let base: string;

beforeAll(async () => {
  srv = await startServer(0);
  base = `http://127.0.0.1:${srv.port}`;
});
afterAll(async () => {
  await srv.close();
});

async function twoDevices() {
  const storageA = new MemStorage();
  const a = new PassVaultStore(storageA, { newKdf: fastKdf });
  await a.create(PW);
  const first = await a.saveItem(login('one'));
  // device B bootstraps from A's blob + secret key (the "link a device" flow)
  const b = new PassVaultStore(new MemStorage({ blob: await blobOf(a), secretKey: await storageA.loadSecretKey() }), {
    newKdf: fastKdf,
  });
  expect(await b.unlock(PW)).toBe(true);
  return { a, b, firstId: first.id };
}

async function linkedClients() {
  const creds = await SyncClient.register(base);
  const ca = new SyncClient();
  const cb = new SyncClient();
  ca.configure({ serverUrl: base, ...creds });
  cb.configure({ serverUrl: base, ...creds });
  return { ca, cb, creds };
}

describe('SyncClient + server', () => {
  it('push then pull round-trips; server stores only an opaque string', async () => {
    const { a } = await twoDevices();
    const { ca, creds } = await linkedClients();
    expect(await ca.pull()).toBeNull();

    const blob = await blobOf(a);
    expect(await ca.push(blob, 0)).toMatchObject({ version: 1 });
    const got = await ca.pull();
    expect(got?.version).toBe(1);
    expect(got?.blob).toEqual(blob);

    // raw server view: a string, no plaintext
    const raw = await fetch(`${base}/v1/accounts/${creds.accountId}/blob`, {
      headers: { Authorization: `Bearer ${creds.token}` },
    });
    const j = (await raw.json()) as { blob: unknown };
    expect(typeof j.blob).toBe('string');
    expect(j.blob as string).not.toContain(SECRET);
    expect(j.blob as string).not.toContain('example.com');
  });

  it('rejects bad / missing tokens with 401', async () => {
    const { creds } = await linkedClients();
    const bad = await fetch(`${base}/v1/accounts/${creds.accountId}/blob`, { headers: { Authorization: 'Bearer nope' } });
    expect(bad.status).toBe(401);
    const none = await fetch(`${base}/v1/accounts/${creds.accountId}/blob`);
    expect(none.status).toBe(401);
  });

  it('stale push conflicts, then sync() merges both devices', async () => {
    const { a, b } = await twoDevices();
    const { ca, cb } = await linkedClients();

    // A uploads initial state (v1)
    expect(await ca.push(await blobOf(a), 0)).toMatchObject({ version: 1 });

    // B changes the vault and syncs (v2)
    const bItem = await b.saveItem(login('from-B'));
    const rb = await cb.sync(b);
    expect(rb.pushed).toBe(true);

    // A changes locally, then pushes stale (If-Match 1) -> conflict
    const aItem = await a.saveItem(login('from-A'));
    const stale = await ca.push(await blobOf(a), 1);
    expect(stale).toEqual({ conflict: true, version: 2 });

    // A's sync() merges B's changes and pushes
    const ra = await ca.sync(a);
    expect(ra.merged).toBe(true);
    expect(ra.pushed).toBe(true);
    expect((await a.getItem(bItem.id))?.title).toBe('from-B');
    expect((await a.getItem(aItem.id))?.title).toBe('from-A');

    // B syncs again and sees A's item
    await cb.sync(b);
    expect((await b.getItem(aItem.id))?.title).toBe('from-A');
    expect(await b.revealSecret(aItem.id, 'pw')).toBe(SECRET);
  });

  it('sync() retries once when the version moves between pull and push', async () => {
    const { a, b } = await twoDevices();
    const { creds } = await linkedClients();
    const sneaky = new SyncClient();
    sneaky.configure({ serverUrl: base, ...creds });
    await sneaky.push(await blobOf(b), 0); // v1 exists

    // wrap fetch so that right after A's first pull, B pushes a newer blob (race)
    let raced = false;
    const racing: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      if (!raced && (init?.method ?? 'GET') === 'GET' && String(input).endsWith('/blob')) {
        raced = true;
        await b.saveItem(login('race'));
        await sneaky.push(await blobOf(b), 1);
      }
      return res;
    };
    const ca = new SyncClient(racing);
    ca.configure({ serverUrl: base, ...creds });
    await a.saveItem(login('local'));
    const r = await ca.sync(a);
    expect(r.retried).toBe(true);
    expect(r.pushed).toBe(true);
    expect((await a.listItems()).map((i) => i.title).sort()).toEqual(['local', 'one', 'race']);
  });

  it('an item saved while an idle sync waits for the server is uploaded by the next one', async () => {
    const { a } = await twoDevices();
    const { creds } = await linkedClients();
    let save = false;
    const c = new SyncClient(async (input, init) => {
      const res = await fetch(input, init);
      if (save && res.status === 304) { save = false; await a.saveItem(login('meanwhile')); }
      return res;
    });
    c.configure({ serverUrl: base, ...creds });
    await c.sync(a);
    save = true;
    const pushed = [(await c.sync(a)).pushed, (await c.sync(a)).pushed];
    expect([save, pushed.filter(Boolean).length]).toEqual([false, 1]);
  });

  /** counts what crosses the wire; `old` hides the etag, like a server that does not know it yet */
  const counting = (creds: { accountId: string; token: string }, old = false) => {
    const n = { full: 0, same: 0, put: 0 };
    const c = new SyncClient(async (input, init) => {
      const res = await fetch(input, init);
      if (init?.method === 'PUT') n.put++;
      else if (res.status === 304) n.same++;
      else if (res.ok) n.full++;
      if (!old || res.status !== 200) return res;
      const { etag: _, ...rest } = (await res.json()) as Record<string, unknown>;
      return new Response(JSON.stringify(rest));
    });
    c.configure({ serverUrl: base, ...creds });
    return { c, n };
  };

  it.each([false, true])('devices with nothing new upload nothing and come to rest (old server: %s)', async (old) => {
    const { a, b, firstId } = await twoDevices();
    const { creds } = await linkedClients();
    const [x, y] = [counting(creds, old), counting(creds, old)];
    await x.c.sync(a);
    await y.c.sync(b);
    await b.saveItem(login('from-B'));
    await a.updateItem(firstId, (i) => ({ ...i, title: 'A' }));
    await b.updateItem(firstId, (i) => ({ ...i, favorite: true }));
    for (let i = 0; i < 3; i++) { await x.c.sync(a); await y.c.sync(b); }
    const before = [x.n.put, y.n.put, x.n.full, y.n.full];
    for (let i = 0; i < 3; i++) {
      expect((await x.c.sync(a)).pushed).toBe(false);
      expect((await y.c.sync(b)).pushed).toBe(false);
    }
    expect([x.n.put, y.n.put]).toEqual(before.slice(0, 2));
    if (!old) expect([x.n.full, y.n.full]).toEqual(before.slice(2));
    for (const s of [a, b]) expect(await s.getItem(firstId)).toMatchObject({ title: 'A', favorite: true });
    const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort().map(([k, x]) => [k, sorted(x)])) : v;
    const reloaded = { ...a, exportBlob: async () => sorted(await a.exportBlob()), importBlob: a.importBlob.bind(a) } as unknown as PassVaultStore; // what chrome.storage does
    expect((await x.c.sync(reloaded)).pushed).toBe(false);
    // a fresh start knows nothing and still has nothing to upload; a deletion travels both ways
    const z = counting(creds, old);
    expect(await z.c.sync(a)).toMatchObject({ pushed: false, merged: true });
    await a.deleteItem(firstId);
    expect((await z.c.sync(a)).pushed).toBe(true);
    await y.c.sync(b);
    expect((await b.listItems()).map((i) => i.title)).toEqual(['from-B']);
  });

  it('a change made just before locking is uploaded by the locked vault, unless another device was faster', async () => {
    const { a, b } = await twoDevices();
    const { ca, cb } = await linkedClients();
    expect(await ca.pushLocal(a)).toBe(false); // never synced: it cannot know what it would overwrite
    await ca.sync(a);
    await cb.sync(b);
    await a.saveItem(login('last second'));
    a.lock();
    expect(await ca.pushLocal(a)).toBe(true);
    await b.saveItem(login('B too'));
    b.lock();
    expect(await cb.pushLocal(b)).toBe(false);
    expect(await b.unlock(PW)).toBe(true);
    await cb.sync(b);
    expect((await b.listItems()).map((i) => i.title).sort()).toEqual(['B too', 'last second', 'one']);
  });

  it('subscribe receives change events', async () => {
    const { a } = await twoDevices();
    const { ca, cb } = await linkedClients();
    const seen: number[] = [];
    const unsub = ca.subscribe((v) => seen.push(v));
    await new Promise((r) => setTimeout(r, 100));
    await cb.push(await blobOf(a), 0);
    for (let i = 0; i < 30 && seen.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    unsub();
    expect(seen).toEqual([1]);
  });
});

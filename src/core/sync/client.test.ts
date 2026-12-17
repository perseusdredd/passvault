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
    expect(await ca.push(blob, 0)).toEqual({ version: 1 });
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
    expect(await ca.push(await blobOf(a), 0)).toEqual({ version: 1 });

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

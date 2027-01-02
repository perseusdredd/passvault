import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { SyncClient } from '@core/sync';
import { cryptoEngine } from '@core/crypto/engine';
import { MemStorage } from '@core/vault/memStorage';
import { PassVaultStore } from '@core/vault/store';
import { DEFAULT_SETTINGS } from '@core/models/settings';
import { startServer, type StartedServer } from '../../server/index';
import { memoryKv } from './kv';
import { createSyncService } from './sync';

let srv: StartedServer;
beforeAll(async () => { srv = await startServer(0); });
afterAll(() => srv.close());

it('a change on one device reaches the other at once, and nothing echoes back', async () => {
  const url = `http://127.0.0.1:${srv.port}`;
  const creds = await SyncClient.register(url);
  const newKdf = () => ({ ...cryptoEngine.newKdfParams(), algo: 'pbkdf2' as const, iterations: 1000 });
  const device = async (storage: MemStorage) => {
    const store = new PassVaultStore(storage, { newKdf });
    const gets = { n: 0 };
    const settings = structuredClone(DEFAULT_SETTINGS);
    const sync = createSyncService({
      store, kv: memoryKv(), debounceMs: 10,
      getSettings: async () => settings,
      patchSync: async (p) => void Object.assign(settings.sync, p),
      createClient: () => new SyncClient((u, i) => { if (!i?.method && String(u).endsWith('/blob')) gets.n++; return fetch(u, i); }),
    });
    await sync.link(url, creds.accountId, creds.token);
    return { store, sync, gets };
  };
  const mem = new MemStorage();
  const a = await device(mem);
  await a.store.create('pw');
  await a.sync.now();
  const b = await device(new MemStorage({ blob: await a.store.exportBlob(), secretKey: await mem.loadSecretKey() }));
  await b.store.unlock('pw');
  await b.sync.now();
  await new Promise((r) => setTimeout(r, 100)); // both streams are open

  const save = (d: typeof a, title: string) => d.store.saveItem({
    id: '', type: 'login', title, vaultId: '', tags: [], favorite: false, archived: false, trashed: false, createdAt: 0, updatedAt: 0, uris: [], sections: [],
  }).then(() => d.sync.schedule());
  const titles = async (d: typeof a) => (await d.store.listItems()).map((i) => i.title).sort();
  await save(b, 'one');
  await vi.waitFor(async () => expect(await titles(a)).toEqual(['one']), 3000);
  await save(a, 'two');
  await vi.waitFor(async () => expect(await titles(b)).toEqual(['one', 'two']), 3000);
  const before = [a.gets.n, b.gets.n];
  await new Promise((r) => setTimeout(r, 200));
  expect([a.gets.n, b.gets.n]).toEqual(before);

  // locked: the stream is closed, later changes wait for the next unlock
  a.store.lock();
  await a.sync.flush();
  await save(b, 'three');
  await b.sync.now();
  await new Promise((r) => setTimeout(r, 100));
  expect(a.gets.n).toBe(before[0]);
  await a.sync.disable();
  await b.sync.disable();
});

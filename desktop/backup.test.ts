import { describe, expect, it } from 'vitest';
import { cryptoEngine } from '@core/crypto/engine';
import { MemStorage } from '@core/vault/memStorage';
import { PassVaultStore } from '@core/vault/store';
import { decryptExport, importNative } from '@core/portability';
import { createHandlers } from '@/background/handlers';
import { dispatch } from '@/background/router';
import { BACKUP_DAY_KEY, localDay, runDailyBackup } from './backup';

const fastKdf = () => ({ ...cryptoEngine.newKdfParams(), algo: 'pbkdf2' as const, iterations: 1000 });

function installFakeChrome(): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      local: {
        get: async (k: string) => (k in data ? { [k]: structuredClone(data[k]) } : {}),
        set: async (o: Record<string, unknown>) => { Object.assign(data, structuredClone(o)); },
        remove: async (k: string) => { delete data[k]; },
      },
    },
  };
  return data;
}

describe('desktop daily encrypted backup', () => {
  it('password unlock writes one backup per day that imports with the master password', async () => {
    const kv = installFakeChrome();
    const store = new PassVaultStore(new MemStorage(), { newKdf: fastKdf });
    await store.init();
    const written: Array<{ name: string; data: string }> = [];
    let today = '2026-12-16';
    let pending: Promise<unknown> = Promise.resolve();
    const handlers = createHandlers({
      store,
      onUnlocked: (pw) => {
        pending = runDailyBackup(pw, { store, today, iterations: 1000, write: async (name, data) => written.push({ name, data }) });
      },
    });
    const call = (method: string, payload: object) =>
      dispatch(handlers, { __passvault: true, method, payload } as never, { kind: 'extension' }) as Promise<any>;

    await call('vault.create', { masterPassword: 'm-1' });
    await store.saveItem({
      id: '', type: 'login', title: 'Bank', vaultId: '', tags: [], favorite: false, archived: false, trashed: false,
      createdAt: 0, updatedAt: 0, uris: [{ href: 'https://bank.example', match: 'domain' }],
      sections: [{ id: 's', fields: [{ id: 'pw', label: 'Password', kind: 'password', value: 's3cret!' }] }],
    });
    await call('vault.lock', {});

    expect((await call('vault.unlock', { masterPassword: 'wrong' })).ok).toBe(false);
    await pending;
    expect(written).toHaveLength(0); // failed unlock never backs up

    expect((await call('vault.unlock', { masterPassword: 'm-1' })).ok).toBe(true);
    await pending;
    expect(written.map((w) => w.name)).toEqual(['PassVault-2026-12-16.json']);
    expect(written[0]!.data).not.toContain('s3cret!');
    const items = importNative(JSON.parse(await decryptExport(written[0]!.data, 'm-1')));
    expect(items.map((i) => i.title)).toEqual(['Bank']);
    await expect(decryptExport(written[0]!.data, 'm-2')).rejects.toThrow();

    await call('vault.lock', {});
    await call('vault.unlock', { masterPassword: 'm-1' });
    await pending;
    expect(written).toHaveLength(1); // same day: skipped

    today = '2026-12-17';
    await call('vault.lock', {});
    await call('vault.unlock', { masterPassword: 'm-1' });
    await pending;
    expect(written.map((w) => w.name)).toEqual(['PassVault-2026-12-16.json', 'PassVault-2026-12-17.json']);
    expect(kv[BACKUP_DAY_KEY]).toBe('2026-12-17');
  });

  it('a failed write does not mark the day done', async () => {
    const kv = installFakeChrome();
    const store = { listItems: async () => [], getItem: async () => null };
    await expect(runDailyBackup('pw', { store, today: '2026-12-16', iterations: 1000, write: async () => { throw new Error('disk full'); } }))
      .rejects.toThrow('disk full');
    expect(kv[BACKUP_DAY_KEY]).toBeUndefined();
  });

  it('localDay is the local calendar date', () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});

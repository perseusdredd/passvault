import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimTab } from './oneTab';
import { openWebStore } from './webStore';

describe('desktop storage: a failed disk write is an error, not "saved"', () => {
  beforeEach(() => vi.resetModules());
  it('rejects, keeps the old value and recovers once the disk works again', async () => {
    let file = '{"keep":1}';
    let broken = false;
    const g = globalThis as unknown as Record<string, unknown>;
    g.window = globalThis;
    g.__TAURI_INTERNALS__ = { invoke: async (cmd: string, a?: { data: string }) => {
      if (cmd === 'load_store') return file;
      if (cmd === 'save_store') { if (broken) throw new Error('no space'); file = a!.data; }
      return [0, false, 0];
    } };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { installChromeShim } = await import('./chrome-shim');
    await installChromeShim();
    delete g.__TAURI_INTERNALS__;
    const s = chrome.storage.local;
    await s.set({ blob: 'v1' });
    broken = true;
    await expect(s.set({ blob: 'v2', fresh: 1 })).rejects.toThrow('no space');
    await expect(s.remove('keep')).rejects.toThrow('no space');
    expect(await s.get(null)).toEqual({ keep: 1, blob: 'v1' });
    broken = false;
    await s.set({ other: true });
    expect(JSON.parse(file)).toEqual({ keep: 1, blob: 'v1', other: true });
  });
});

describe('web app: the vault in IndexedDB', () => {
  const KEY = 'pv:chrome-storage';
  let disk: Map<string, string>;
  let opened: Array<{ closed: boolean }>;
  let ls: Map<string, string>;
  /** As much of IndexedDB as webStore.ts uses; a closed connection throws on use, as the real one does. */
  const request = <T>(result: T) => {
    const r = { result, onsuccess: null as null | (() => void) };
    queueMicrotask(() => r.onsuccess?.());
    return r;
  };
  const connect = () => {
    const conn = { closed: false, transaction: () => {
      if (conn.closed) throw Object.assign(new Error('closing'), { name: 'InvalidStateError' });
      const tx = { oncomplete: null as null | (() => void), objectStore: () => ({
        get: (k: string) => request(disk.get(k)),
        put: (v: string, k: string) => { queueMicrotask(() => { disk.set(k, v); tx.oncomplete?.(); }); },
      }) };
      return tx;
    } };
    opened.push(conn);
    return request(conn);
  };
  const worker = (answers: boolean) => vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => ({
    active: { postMessage: (_m: string, [port]: MessagePort[]) => { if (answers) port!.postMessage('idb'); } },
  }) } });
  beforeEach(() => {
    disk = new Map(); opened = []; ls = new Map();
    vi.stubGlobal('indexedDB', { open: connect });
    vi.stubGlobal('localStorage', { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => void ls.set(k, v), removeItem: (k: string) => void ls.delete(k) });
    worker(true);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('moves the vault once the worker serves pages that know the new place', async () => {
    ls.set(KEY, 'vault');
    expect(await (await openWebStore()).load()).toBe('vault');
    expect([disk.get(KEY), ls.has(KEY)]).toEqual(['vault', false]);
  });
  it('leaves it where the old page finds it while the old worker is in charge', async () => {
    worker(false);
    ls.set(KEY, 'vault');
    const s = await openWebStore();
    expect(await s.load()).toBe('vault');
    await s.save('edited');
    expect([disk.size, ls.get(KEY)]).toEqual([0, 'edited']);
  });
  it('keeps a vault an older build made in between', async () => {
    disk.set(KEY, 'new');
    ls.set(KEY, 'made by the old build');
    expect(await (await openWebStore()).load()).toBe('new');
    expect([disk.get(`${KEY}:aside`), ls.has(KEY)]).toEqual(['made by the old build', false]);
  });
  it('opens the database again when the browser dropped the connection, and the last save wins', async () => {
    const s = await openWebStore();
    await s.load();
    opened[0]!.closed = true;
    await Promise.all([s.save('1'), s.save('2')]);
    expect(disk.get(KEY)).toBe('2');
    expect(opened).toHaveLength(2);
  });
});

describe('web app: one live tab', () => {
  /** The bits of navigator.locks the app uses. */
  const fakeLocks = () => {
    let owner: ((e: Error) => void) | null = null;
    return { request: (_n: string, o: { steal?: boolean }, cb: (l: unknown) => Promise<void> | void) => new Promise((_res, rej) => {
      if (owner && !o.steal) { void cb(null); return; }
      owner?.(new Error('AbortError'));
      owner = rej;
      void cb({});
    }) };
  };
  it('the second tab waits, and taking over stops the first', async () => {
    const locks = fakeLocks();
    const [lostA, lostB] = [vi.fn(), vi.fn()];
    expect(await claimTab(locks, false, lostA)).toBe(true);
    expect(await claimTab(locks, false, lostB)).toBe(false);
    expect(await claimTab(locks, true, lostB)).toBe(true);
    await Promise.resolve();
    expect(lostA).toHaveBeenCalledTimes(1);
    expect(lostB).not.toHaveBeenCalled();
    expect(await claimTab(undefined, false, lostA)).toBe(true);
  });
});

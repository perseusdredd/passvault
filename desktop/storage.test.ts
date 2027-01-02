import { beforeEach, describe, expect, it, vi } from 'vitest';
import { claimTab } from './oneTab';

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

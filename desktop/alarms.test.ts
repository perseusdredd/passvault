import { afterEach, describe, expect, it, vi } from 'vitest';
import { overdueAlarms } from './chrome-shim';

describe('alarm catch-up by wall clock', () => {
  afterEach(() => vi.useRealTimers());

  it('lists only alarms whose due time has passed', () => {
    expect(overdueAlarms(new Map([['a', 100], ['b', 200], ['c', 300]]), 200)).toEqual(['a', 'b']);
    expect(overdueAlarms(new Map(), 1)).toEqual([]);
  });

  it('web app: auto-lock fires when the page becomes visible after its timer was frozen', async () => {
    const mem = new Map<string, string>();
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v),
    };
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const win = Object.assign(new EventTarget(), {
      setTimeout: (...a: Parameters<typeof setTimeout>) => setTimeout(...a),
      setInterval: (...a: Parameters<typeof setInterval>) => setInterval(...a),
      clearTimeout: (t: number) => clearTimeout(t), clearInterval: (t: number) => clearInterval(t),
    });
    (globalThis as unknown as { document: unknown }).document = doc;
    (globalThis as unknown as { window: unknown }).window = win;
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'] });
    vi.resetModules();
    const { installChromeShim } = await import('./chrome-shim');
    await installChromeShim();
    const { startBackground } = await import('@/background');
    const { dispose } = await startBackground();
    const call = (method: string, payload: object = {}) =>
      chrome.runtime.sendMessage({ __passvault: true, method, payload }) as Promise<any>;

    expect((await call('vault.create', { masterPassword: 'pw-1' })).ok).toBe(true);
    await vi.waitFor(async () => expect(await chrome.alarms.get('pv:autolock')).toBeDefined());

    // app in the background, phone asleep: 20 min pass on the clock but no timer runs
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    vi.setSystemTime(Date.now() + 20 * 60_000);
    expect((await call('vault.state')).state).toBe('unlocked');

    // back in front: the overdue auto-lock fires at once
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(async () => expect((await call('vault.state')).state).toBe('locked'));

    // a short trip to the background does not lock
    expect((await call('vault.unlock', { masterPassword: 'pw-1' })).ok).toBe(true);
    vi.setSystemTime(Date.now() + 60_000);
    win.dispatchEvent(new Event('focus'));
    expect((await call('vault.state')).state).toBe('unlocked');
    dispose();
  }, 60000);
});

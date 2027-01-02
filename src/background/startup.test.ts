import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '@core/models/settings';
import { DEFAULT_SETTINGS } from '@core/models/settings';
import type { VaultStore } from '@core/vault/types';
import { AUTOLOCK_ALARM, KEEP_ALIVE_MS, startLifecycle } from './lifecycle';
import { trackActivity, ACTIVITY_MS } from '@/lib/activity';

type Fn = (...a: any[]) => unknown;
const event = () => {
  const fns = new Set<Fn>();
  return { fns, addListener: (f: Fn) => void fns.add(f), removeListener: (f: Fn) => void fns.delete(f) };
};

function fakeChrome(local: Record<string, unknown> = {}) {
  const onMessage = event();
  const onAlarm = event();
  const alarms = new Map<string, chrome.alarms.AlarmCreateInfo>();
  let openDisk: () => void = () => {};
  const disk = new Promise<void>((r) => { openDisk = r; });
  const getPlatformInfo = vi.fn(async () => ({}));
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      local: {
        get: async (k: string) => { await disk; return k in local ? { [k]: structuredClone(local[k]) } : {}; },
        set: async (o: object) => void Object.assign(local, structuredClone(o)),
        remove: async (k: string) => void delete local[k],
        setAccessLevel: async () => {},
      },
    },
    runtime: { id: 'pv', getURL: (p: string) => `chrome-extension://pv/${p}`, onMessage, getPlatformInfo },
    alarms: {
      create: (n: string, i: chrome.alarms.AlarmCreateInfo) => void alarms.set(n, i),
      clear: async (n: string) => alarms.delete(n),
      get: async (n: string) => alarms.get(n),
      onAlarm,
    },
  };
  return { onMessage, onAlarm, alarms, openDisk, getPlatformInfo };
}

describe('service worker start', () => {
  it('answers the message that woke the worker, with the state read from disk', async () => {
    const c = fakeChrome({ 'pv:blob': { v: 1, items: [], vaults: [] } });
    const { startBackground } = await import('./index');
    const started = startBackground();
    // Chrome delivers the event right after the first synchronous run of the script
    expect(c.onAlarm.fns.size).toBe(1);
    const reply = new Promise<any>((resolve) => {
      const handled = [...c.onMessage.fns].map((f) =>
        f({ __passvault: true, method: 'vault.state', payload: {} }, { id: 'pv', url: 'chrome-extension://pv/popup.html' }, resolve));
      expect(handled).toContain(true);
    });
    c.openDisk();
    expect((await reply).state).toBe('locked'); // not 'uninitialized', which would offer to create a new vault
    (await started).dispose();
    expect(c.onMessage.fns.size).toBe(0);
  });
});

describe('unlocked vault lifetime', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const setup = (patch: Partial<Settings> = {}) => {
    const c = fakeChrome();
    let state = 'unlocked';
    const store = { state: () => ({ state, itemCount: 0 }), lock: () => { state = 'locked'; } } as unknown as VaultStore;
    const life = startLifecycle({ store, getSettings: async () => ({ ...DEFAULT_SETTINGS, ...patch }) });
    return { ...c, store, life, unlock: () => { state = 'unlocked'; } };
  };

  it('keeps the worker alive only while unlocked', async () => {
    const c = setup();
    await c.life.rearm();
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS * 3);
    expect(c.getPlatformInfo).toHaveBeenCalledTimes(3);
    for (const f of c.onAlarm.fns) f({ name: AUTOLOCK_ALARM });
    expect(c.store.state().state).toBe('locked');
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS * 3);
    expect(c.getPlatformInfo).toHaveBeenCalledTimes(3);
    await c.life.rearm(); // settings change while locked
    await vi.advanceTimersByTimeAsync(KEEP_ALIVE_MS * 3);
    expect(c.getPlatformInfo).toHaveBeenCalledTimes(3);
  });

  it('activity restarts the auto-lock countdown, never while locked or when it is off', async () => {
    const c = setup({ autoLockMinutes: 7 });
    await c.life.touch();
    expect(c.alarms.get(AUTOLOCK_ALARM)).toEqual({ delayInMinutes: 7 });
    c.store.lock();
    await c.life.disarm();
    await c.life.touch();
    expect(c.alarms.has(AUTOLOCK_ALARM)).toBe(false);
    const never = setup({ autoLockMinutes: 0 });
    await never.life.touch();
    expect(never.alarms.has(AUTOLOCK_ALARM)).toBe(false);
  });

  it('typing and clicking report activity, at most once per interval', () => {
    const sendMessage = vi.fn(async () => ({ ok: true }));
    (globalThis as unknown as { chrome: unknown }).chrome = { runtime: { sendMessage } };
    const target = new EventTarget();
    let t = 0;
    trackActivity(target, () => t);
    for (let i = 0; i < 5; i++) target.dispatchEvent(new Event('keydown'));
    expect(sendMessage).toHaveBeenCalledTimes(1);
    t = ACTIVITY_MS;
    target.dispatchEvent(new Event('pointerdown'));
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });
});

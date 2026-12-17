import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextIdleState, IDLE_POLL_MS, type IdleSample } from './chrome-shim';

describe('desktop chrome.idle state from Rust samples', () => {
  it('locked session wins, then idle vs active by the detection interval', () => {
    expect(nextIdleState([0, true, 0], 0, 60)).toBe('locked');
    expect(nextIdleState([60, false, 0], 0, 60)).toBe('idle');
    expect(nextIdleState([59, false, 0], 0, 60)).toBe('active');
  });
  it('a jump in time-asleep between polls means the PC slept -> locked', () => {
    expect(nextIdleState([0, false, 600_000], 0, 60)).toBe('locked');
    expect(nextIdleState([0, false, 600_000], 600_000, 60)).toBe('active'); // next poll: no new sleep
    expect(nextIdleState([0, false, 40], 0, 60)).toBe('active'); // tick-count jitter is not sleep
    expect(nextIdleState([0, false, 600_000], null, 60)).toBe('active'); // first poll has no baseline
  });
});

describe('desktop shell with a fake Tauri backend', () => {
  afterEach(() => vi.useRealTimers());

  it('Windows lock and sleep lock the vault; clipboard clear reaches Rust', async () => {
    let sample: IdleSample = [0, false, 0];
    const calls: string[] = [];
    let saved = '{}';
    const invoke = async (cmd: string, args?: { data?: string }) => {
      calls.push(cmd);
      if (cmd === 'load_store') return saved;
      if (cmd === 'save_store') { saved = args!.data!; return null; }
      if (cmd === 'idle_state') return sample;
      if (cmd === 'clear_clipboard') return null;
      throw new Error(`unexpected ${cmd}`);
    };
    (globalThis as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { invoke };
    (globalThis as unknown as { window: unknown }).window = globalThis;
    vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout'] });
    vi.resetModules(); // the static import above loaded the shim before the fake Tauri global existed
    const { installChromeShim } = await import('./chrome-shim');
    await installChromeShim();
    const { startBackground } = await import('@/background');
    const { dispose } = await startBackground();
    const call = (method: string, payload: object = {}) =>
      chrome.runtime.sendMessage({ __passvault: true, method, payload }) as Promise<any>;
    const poll = () => vi.advanceTimersByTimeAsync(IDLE_POLL_MS);

    expect((await call('vault.create', { masterPassword: 'pw-1' })).ok).toBe(true);
    await poll();
    expect((await call('vault.state')).state).toBe('unlocked');

    sample = [0, true, 0]; // Win+L
    await poll();
    expect((await call('vault.state')).state).toBe('locked');

    sample = [0, false, 0];
    await poll();
    expect((await call('vault.unlock', { masterPassword: 'pw-1' })).ok).toBe(true);
    sample = [0, false, 30 * 60_000]; // resumed from 30 min of sleep
    await poll();
    expect((await call('vault.state')).state).toBe('locked');

    sample = [0, false, 30 * 60_000];
    await poll();
    expect((await call('vault.unlock', { masterPassword: 'pw-1' })).ok).toBe(true);
    sample = [15 * 60, false, 30 * 60_000]; // default 15 min auto-lock, no input for 15 min
    await poll();
    expect((await call('vault.state')).state).toBe('locked');

    expect((await call('clipboard.copied', { seconds: 5 })).ok).toBe(true);
    expect(calls).not.toContain('clear_clipboard');
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(calls).toContain('clear_clipboard')); // a few async hops after the timer
    dispose();
  }, 60000);
});

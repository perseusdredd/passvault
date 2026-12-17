/**
 * M5: unlock-attempt throttling. State lives in chrome.storage.session so it survives
 * service-worker restarts but not a browser restart. Exponential backoff from the 3rd
 * consecutive failure; a hard lockout after MAX_FAILURES.
 */
import { chromeKv, type Kv } from './kv';

export const THROTTLE_KEY = 'pv:unlock-throttle';
export const MAX_FAILURES = 8;
export const LOCKOUT_MS = 15 * 60_000;
const MAX_BACKOFF_MS = 5 * 60_000;

interface ThrottleState {
  failures: number;
  nextAllowedAt: number;
}

export interface Throttle {
  /** null when an attempt may proceed, else a typed error string `throttled:<seconds>`. */
  check(): Promise<string | null>;
  recordFailure(): Promise<void>;
  reset(): Promise<void>;
  /** consecutive failed attempts so far (since the last success, this browser session) */
  failures(): Promise<number>;
}

/** delay after the n-th consecutive failure (n>=1) */
export function backoffMs(failures: number): number {
  if (failures >= MAX_FAILURES) return LOCKOUT_MS;
  if (failures < 3) return 0;
  return Math.min(MAX_BACKOFF_MS, 2 ** (failures - 2) * 1000);
}

export function createThrottle(kv: Kv = chromeKv('session'), now: () => number = Date.now): Throttle {
  const read = async (): Promise<ThrottleState> => {
    const s = await kv.get<ThrottleState>(THROTTLE_KEY);
    if (!s || typeof s.failures !== 'number' || typeof s.nextAllowedAt !== 'number') return { failures: 0, nextAllowedAt: 0 };
    return s;
  };
  return {
    async check() {
      const s = await read();
      const wait = s.nextAllowedAt - now();
      return wait > 0 ? `throttled:${Math.ceil(wait / 1000)}` : null;
    },
    async recordFailure() {
      const s = await read();
      const failures = s.failures + 1;
      await kv.set(THROTTLE_KEY, { failures, nextAllowedAt: now() + backoffMs(failures) });
    },
    async reset() {
      await kv.remove(THROTTLE_KEY);
    },
    async failures() {
      return (await read()).failures;
    },
  };
}

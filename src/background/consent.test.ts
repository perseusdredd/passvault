import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConsentRequest } from '@/lib/consent';
import {
  requestConsent, handleConsentMessage, handleWindowRemoved, pendingCount, type ConsentEnv,
} from './consent';

const req = (id: string): ConsentRequest => ({ id, kind: 'get', rpId: 'example.com', origin: 'https://example.com' });

function fakeEnv(timeoutMs = 60_000) {
  const closed: number[] = [];
  let next = 100;
  const env: ConsentEnv = {
    openWindow: async () => next++,
    closeWindow: (id) => void closed.push(id),
    timeoutMs,
  };
  return { env, closed };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => vi.useRealTimers());

describe('requestConsent', () => {
  it('serves the pending request to a pull and resolves on approve', async () => {
    const { env, closed } = fakeEnv();
    const p = requestConsent(req('a'), env);
    await tick();
    expect(handleConsentMessage({ __pvConsent: 'pull', id: 'a' })).toEqual({ __pvConsent: 'request', request: req('a') });
    expect(handleConsentMessage({ __pvConsent: 'pull', id: 'nope' })).toBeUndefined();
    handleConsentMessage({ __pvConsent: 'result', result: { id: 'a', approved: true, verified: true } });
    expect(await p).toEqual({ id: 'a', approved: true, verified: true });
    expect(closed).toEqual([100]);
    expect(pendingCount()).toBe(0);
  });

  it('verified cannot be set without approval; truthy non-boolean is not approval', async () => {
    const { env } = fakeEnv();
    const p = requestConsent(req('b'), env);
    handleConsentMessage({ __pvConsent: 'result', result: { id: 'b', approved: 'yes', verified: true } });
    expect(await p).toEqual({ id: 'b', approved: false, verified: false });
  });

  it('ignores results for unknown ids and a second result for the same id', async () => {
    const { env } = fakeEnv();
    const p = requestConsent(req('c'), env);
    handleConsentMessage({ __pvConsent: 'result', result: { id: 'zzz', approved: true, verified: true } });
    expect(pendingCount()).toBe(1);
    handleConsentMessage({ __pvConsent: 'result', result: { id: 'c', approved: false, verified: false } });
    handleConsentMessage({ __pvConsent: 'result', result: { id: 'c', approved: true, verified: true } });
    expect((await p).approved).toBe(false);
  });

  it('denies on timeout and closes the window', async () => {
    vi.useFakeTimers();
    const { env, closed } = fakeEnv(60_000);
    const p = requestConsent(req('d'), env);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_001);
    expect(await p).toEqual({ id: 'd', approved: false, verified: false });
    expect(closed).toEqual([100]);
  });

  it('denies when the user closes the window', async () => {
    const { env } = fakeEnv();
    const p = requestConsent(req('e'), env);
    await tick();
    handleWindowRemoved(100);
    expect((await p).approved).toBe(false);
  });

  it('denies when the window cannot be opened', async () => {
    const env: ConsentEnv = {
      openWindow: async () => {
        throw new Error('x');
      },
      closeWindow: () => {},
      timeoutMs: 1000,
    };
    expect((await requestConsent(req('f'), env)).approved).toBe(false);
  });
});

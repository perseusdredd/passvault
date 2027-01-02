import { rpc } from './rpc';

/** At most one report per this many ms. */
export const ACTIVITY_MS = 15_000;
let tracking = false;

/**
 * Report typing and clicking in this window to the background, so auto-lock counts idle minutes and never
 * closes the vault on someone who is in the middle of an edit. Safe to call once per mounted view.
 */
export function trackActivity(target: EventTarget = window, now: () => number = Date.now): void {
  if (tracking) return;
  tracking = true;
  let last = -Infinity;
  const report = () => {
    if (now() - last < ACTIVITY_MS) return;
    last = now();
    void rpc('vault.active', {}).catch(() => { /* background restarting: the next event reports again */ });
  };
  for (const type of ['pointerdown', 'keydown', 'wheel']) target.addEventListener(type, report, { capture: true, passive: true });
}

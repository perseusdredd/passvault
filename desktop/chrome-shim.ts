/**
 * Minimal `chrome.*` for the desktop shell. The background (store + handlers + router) runs in the
 * same window as the UI, so runtime.sendMessage just calls the registered onMessage listeners.
 * Only the surface PassVault uses is implemented. Content-script-only features (autofill, passkeys)
 * do not exist on desktop. chrome.idle and the offscreen clipboard clear are backed by Rust commands.
 */
import { OFFSCREEN_CLEAR } from '@/background/clipboard';
import { openWebStore } from './webStore';

type Listener = (msg: unknown, sender: unknown, send: (r: unknown) => void) => boolean | void;
type Obj = Record<string, unknown>;

/** Persistence: a Rust-side file inside Tauri (survives reinstall/webview resets); IndexedDB in a plain browser. */
interface Persist { load(): Promise<string>; /** rejects when nothing was stored */ save(s: string): Promise<void> }

const tauriInvoke = (globalThis as unknown as { __TAURI_INTERNALS__?: { invoke(cmd: string, args?: object): Promise<unknown> } }).__TAURI_INTERNALS__?.invoke;

function persistence(): Persist | null {
  if (tauriInvoke) {
    // Serialize writes so an older snapshot can never land after a newer one.
    let chain: Promise<unknown> = Promise.resolve();
    return {
      load: () => tauriInvoke('load_store') as Promise<string>,
      save: (s) => {
        const done = chain.then(() => tauriInvoke('save_store', { data: s })).then(() => undefined);
        chain = done.catch((e) => console.error('vault save failed', e));
        return done;
      },
    };
  }
  if (typeof indexedDB !== 'undefined') {
    const store = openWebStore();
    return { load: async () => (await store).load(), save: async (s) => (await store).save(s) };
  }
  if (typeof localStorage !== 'undefined') {
    return { load: async () => localStorage.getItem('pv:chrome-storage') ?? '{}', save: async (s) => localStorage.setItem('pv:chrome-storage', s) };
  }
  return null;
}

export type IdleState = 'active' | 'idle' | 'locked';
/** Alarms whose wall-clock due time has passed (their timers may have been frozen). */
export function overdueAlarms(dues: ReadonlyMap<string, number>, now: number): string[] {
  return [...dues].filter(([, due]) => due <= now).map(([name]) => name);
}

/** One `idle_state` reading from Rust: [idle seconds, session locked, ms asleep since boot]. */
export type IdleSample = [number, boolean, number];
/** More asleep time than this between two polls means the PC slept (tick-count jitter is ~ms). */
const SLEPT_MS = 5_000;
export const IDLE_POLL_MS = 10_000;

/** chrome.idle semantics from one poll; a sleep since the last poll reports 'locked' (lifecycle then locks). */
export function nextIdleState([idleSecs, locked, asleepMs]: IdleSample, prevAsleepMs: number | null, intervalSecs: number): IdleState {
  if (locked || (prevAsleepMs !== null && asleepMs - prevAsleepMs > SLEPT_MS)) return 'locked';
  return idleSecs >= intervalSecs ? 'idle' : 'active';
}

function area(initial: Obj, persist: ((o: Obj) => Promise<void>) | null) {
  let all = initial;
  const read = (): Obj => all;
  /** Like real chrome.storage: rejects when it was not stored, and then still reads the old values. */
  const write = async (o: Obj, keys: string[]) => {
    const before = all;
    all = o;
    try {
      await persist?.(o);
    } catch (e) {
      const back = { ...all };
      for (const k of keys) {
        if (back[k] !== o[k]) continue; // overwritten meanwhile by a later call
        if (k in before) back[k] = before[k]; else delete back[k];
      }
      all = back;
      throw e;
    }
  };
  return {
    get: async (keys?: string | string[] | null): Promise<Obj> => {
      const all = read();
      if (keys == null) return structuredClone(all);
      const ks = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(ks.filter((k) => k in all).map((k) => [k, structuredClone(all[k])]));
    },
    set: (o: Obj) => write({ ...read(), ...structuredClone(o) }, Object.keys(o)),
    remove: async (keys: string | string[]) => {
      const next = { ...read() };
      const ks = Array.isArray(keys) ? keys : [keys];
      for (const k of ks) delete next[k];
      await write(next, ks);
    },
    setAccessLevel: async () => {},
  };
}

export async function installChromeShim(): Promise<void> {
  const p = persistence();
  const initial = JSON.parse((await p?.load()) ?? '{}') as Obj;
  const listeners = new Set<Listener>();
  const alarmFns = new Set<(a: { name: string }) => void>();
  const timers = new Map<string, number>();
  const BASE = 'app://passvault/';

  // chrome.idle: poll Rust and fire onStateChanged on transitions, like Chrome does.
  // shortcut: a hidden webview's timers may be throttled to ~1/min, so lock/idle can lag up to a minute; push from Rust (window.eval) if that matters.
  const idleFns = new Set<(s: IdleState) => void>();
  let detectionSecs = 60;
  let idleNow: IdleState = 'active';
  let lastAsleep: number | null = null;
  if (tauriInvoke) {
    window.setInterval(() => {
      void (tauriInvoke('idle_state') as Promise<IdleSample>).then((sample) => {
        const next = nextIdleState(sample, lastAsleep, detectionSecs);
        lastAsleep = sample[2];
        if (next !== idleNow) { idleNow = next; idleFns.forEach((f) => f(next)); }
      }).catch(() => { /* probe unavailable: no idle events */ });
    }, IDLE_POLL_MS);
  }

  // Wall-clock due time of every pending alarm: timers stall while iOS freezes a backgrounded web app or the
  // device sleeps, so overdue alarms (auto-lock) are fired as soon as the page is visible again.
  const dues = new Map<string, number>();
  const periods = new Map<string, number>();
  const fireAlarm = (name: string) => alarmFns.forEach((f) => f({ name }));
  const alarms = {
    create(name: string, info: { delayInMinutes?: number; when?: number; periodInMinutes?: number }) {
      void alarms.clear(name);
      const delay = info.when ? Math.max(0, info.when - Date.now()) : (info.delayInMinutes ?? 0) * 60_000;
      const period = info.periodInMinutes ? info.periodInMinutes * 60_000 : 0;
      dues.set(name, Date.now() + delay);
      if (period) periods.set(name, period);
      const fire = () => { if (period) dues.set(name, Date.now() + period); else { dues.delete(name); timers.delete(name); } fireAlarm(name); };
      timers.set(name, window.setTimeout(() => {
        fire();
        if (period) timers.set(name, window.setInterval(fire, period));
      }, delay));
    },
    clear: async (name: string) => { clearTimeout(timers.get(name)); clearInterval(timers.get(name)); dues.delete(name); periods.delete(name); return timers.delete(name); },
    get: async (name: string) => (timers.has(name) ? { name } : undefined),
    onAlarm: { addListener: (f: (a: { name: string }) => void) => alarmFns.add(f), removeListener: (f: (a: { name: string }) => void) => alarmFns.delete(f) },
  };

  const catchUp = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const now = Date.now();
    for (const name of overdueAlarms(dues, now)) {
      const period = periods.get(name);
      if (period) dues.set(name, now + period); // its interval keeps running
      else { clearTimeout(timers.get(name)); timers.delete(name); dues.delete(name); }
      fireAlarm(name);
    }
  };
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', catchUp);
    window.addEventListener('pageshow', catchUp);
    window.addEventListener('focus', catchUp);
  }

  // Every copy in the app is a secret (or the timed clear): Rust writes it marked to stay out of
  // Windows clipboard history (Win+V), cloud clipboard and clipboard monitors.
  if (tauriInvoke && typeof navigator !== 'undefined' && navigator.clipboard) {
    const nativeWrite = navigator.clipboard.writeText.bind(navigator.clipboard);
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      // if Rust cannot open the clipboard, the plain WebView write still copies (as before this change)
      value: (text: string) => tauriInvoke('write_clipboard', { text: String(text) }).then(() => undefined, () => nativeWrite(String(text))),
    });
  }

  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: { local: area(initial, p ? (o) => p.save(JSON.stringify(o)) : null), session: area({}, null) },
    runtime: {
      id: 'passvault-desktop',
      getURL: (p: string) => BASE + p,
      getContexts: async () => [],
      onSuspend: { addListener() {}, removeListener() {} },
      onMessage: {
        addListener: (l: Listener) => listeners.add(l),
        removeListener: (l: Listener) => listeners.delete(l),
      },
      sendMessage: (msg: unknown) =>
        new Promise((resolve) => {
          // The background's "offscreen document" clear lands here; Rust empties the system clipboard.
          if (tauriInvoke && typeof msg === 'object' && msg !== null && (msg as Obj)[OFFSCREEN_CLEAR] === true) {
            void tauriInvoke('clear_clipboard').then(() => resolve({ ok: true }), () => resolve({ ok: false }));
            return;
          }
          const sender = { id: 'passvault-desktop', url: `${BASE}popup.html` };
          for (const l of listeners) if (l(msg, sender, resolve)) return;
          resolve(undefined);
        }),
    },
    alarms,
    idle: {
      setDetectionInterval: (secs: number) => { detectionSecs = Math.max(15, secs); },
      onStateChanged: { addListener: (f: (s: IdleState) => void) => idleFns.add(f), removeListener: (f: (s: IdleState) => void) => idleFns.delete(f) },
    },
    // Lets the background's clearClipboardViaOffscreen run; the message itself is handled in sendMessage.
    ...(tauriInvoke ? { offscreen: { hasDocument: async () => true, createDocument: async () => {} } } : {}),
    windows: { create: async () => ({}), remove: async () => {} },
  };
}

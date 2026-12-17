import type { Settings } from '@core/models/settings';
import type { VaultStore } from '@core/vault/types';

export const AUTOLOCK_ALARM = 'pv:autolock';
export const CLIPBOARD_ALARM = 'pv:clipboard-clear';

export interface LifecycleDeps {
  store: VaultStore;
  getSettings: () => Promise<Settings>;
  /** extra work on rearm (e.g. the sync alarm) */
  onRearm?: () => Promise<void>;
  /** CLIPBOARD_ALARM fired */
  onClipboardAlarm?: () => void;
  /** any other alarm name (e.g. the sync alarm) */
  onOtherAlarm?: (name: string) => void;
  /** the lifecycle locked the vault (autolock/idle/suspend) */
  onLocked?: () => void;
}

export interface Lifecycle {
  /** (re)arm timers after unlock / settings change / user activity */
  rearm(): Promise<void>;
  /** disarm timers (after lock) */
  disarm(): Promise<void>;
  dispose(): void;
}

export function startLifecycle(deps: LifecycleDeps): Lifecycle {
  const hasChrome = typeof chrome !== 'undefined';
  const disposers: Array<() => void> = [];

  const lock = () => {
    deps.store.lock();
    deps.onLocked?.();
  };

  async function rearm(): Promise<void> {
    if (!hasChrome) return;
    await deps.onRearm?.();
    const s = await deps.getSettings();
    if (chrome.alarms) {
      await chrome.alarms.clear(AUTOLOCK_ALARM);
      if (s.autoLockMinutes > 0 && deps.store.state().state === 'unlocked') {
        chrome.alarms.create(AUTOLOCK_ALARM, { delayInMinutes: s.autoLockMinutes });
      }
    }
    if (chrome.idle && s.autoLockMinutes > 0) {
      // detection interval is in seconds, minimum 15
      chrome.idle.setDetectionInterval(Math.max(15, Math.round(s.autoLockMinutes * 60)));
    }
  }

  async function disarm(): Promise<void> {
    if (hasChrome && chrome.alarms) await chrome.alarms.clear(AUTOLOCK_ALARM);
  }

  if (hasChrome) {
    if (chrome.alarms?.onAlarm) {
      const onAlarm = (a: chrome.alarms.Alarm) => {
        if (a.name === AUTOLOCK_ALARM) lock();
        else if (a.name === CLIPBOARD_ALARM) deps.onClipboardAlarm?.();
        else deps.onOtherAlarm?.(a.name);
      };
      chrome.alarms.onAlarm.addListener(onAlarm);
      disposers.push(() => chrome.alarms.onAlarm.removeListener(onAlarm));
    }
    if (chrome.idle?.onStateChanged) {
      const onIdle = (state: string) => {
        void deps.getSettings().then((s) => {
          if (state === 'locked') lock();
          else if (state === 'idle' && s.autoLockMinutes > 0) lock();
        });
      };
      chrome.idle.onStateChanged.addListener(onIdle);
      disposers.push(() => chrome.idle.onStateChanged.removeListener(onIdle));
    }
    if (chrome.runtime?.onSuspend) {
      const onSuspend = () => {
        void deps.getSettings().then((s) => {
          if (s.lockOnBrowserClose) lock();
        });
      };
      chrome.runtime.onSuspend.addListener(onSuspend);
      disposers.push(() => chrome.runtime.onSuspend.removeListener(onSuspend));
    }
  }

  return {
    rearm,
    disarm,
    dispose: () => disposers.splice(0).forEach((d) => d()),
  };
}

export interface ClipboardClearer {
  /** schedule a clear in `seconds`; no-op when 0 */
  schedule(seconds: number): void;
  cancel(): void;
  /** cancel any pending timer/alarm and clear right now */
  flush(): void;
  /** clear right now only if a copied secret is still waiting for its timed clear (on lock) */
  flushPending(): void;
}

/**
 * Clipboard-clear scheduler. `clear` performs the actual wipe (e.g. via an
 * offscreen document). Uses setTimeout plus a chrome alarm as a backstop.
 */
export function createClipboardClearer(clear: () => void | Promise<void>): ClipboardClearer {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (typeof chrome !== 'undefined' && chrome.alarms) void chrome.alarms.clear(CLIPBOARD_ALARM);
  };
  const flush = () => {
    cancel();
    void Promise.resolve(clear()).catch(() => {});
  };
  return {
    flush,
    flushPending() { if (timer) flush(); },
    schedule(seconds: number) {
      cancel();
      if (!(seconds > 0)) return;
      timer = setTimeout(flush, seconds * 1000);
      if (typeof chrome !== 'undefined' && chrome.alarms) {
        chrome.alarms.create(CLIPBOARD_ALARM, { when: Date.now() + seconds * 1000 });
      }
    },
    cancel,
  };
}

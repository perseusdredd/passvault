import { PassVaultStore } from '@core/vault/store';
import { ChromeBlobStorage } from '@core/vault/chromeStorage';
import { createHandlers } from './handlers';
import { registerRouter } from './router';
import { startLifecycle, createClipboardClearer } from './lifecycle';
import { loadSettings, saveSettings, mergeSettings } from './settingsStore';
import { createSyncService } from './sync';
import { registerConsentListener } from './consent';
import { clearClipboardViaOffscreen } from './clipboard';
import { chromeFillTriggerApi, registerFillTriggers } from './fillTriggers';

export { createHandlers } from './handlers';
export { dispatch, registerRouter } from './router';

/** M4: keep content scripts out of chrome.storage.local (pv:blob / pv:sk / pv:sync). */
async function restrictStorageAccess(): Promise<void> {
  try {
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  } catch {
    /* older Chrome / non-Chromium: not supported */
  }
}

/** Wire store + settings + handlers + router + lifecycle. Call once from the service worker. */
export async function startBackground(
  opts: { onUnlocked?: (store: PassVaultStore, masterPassword: string) => void; hibpRangeUrl?: string } = {},
): Promise<{ store: PassVaultStore; dispose: () => void }> {
  await restrictStorageAccess();
  const store = new PassVaultStore(new ChromeBlobStorage());
  await store.init();

  const clipboard = createClipboardClearer(clearClipboardViaOffscreen);
  const sync = createSyncService({
    store,
    getSettings: loadSettings,
    patchSync: async (patch) => {
      const next = mergeSettings(await loadSettings(), { sync: patch } as Parameters<typeof mergeSettings>[1]);
      await saveSettings(next);
      await lifecycle.rearm();
    },
  });
  const lifecycle = startLifecycle({
    store,
    getSettings: loadSettings,
    onRearm: () => sync.rearm(),
    onClipboardAlarm: () => clipboard.flush(),
    onOtherAlarm: (name) => sync.onAlarm(name),
    onLocked: () => clipboard.flushPending(), // auto-lock: a copied secret does not outlive the unlocked vault
  });
  const fillApi = chromeFillTriggerApi();
  const fillTriggers = fillApi
    ? registerFillTriggers(fillApi, {
      isUnlocked: () => store.state().state === 'unlocked',
      locale: async () => (await loadSettings()).locale,
    })
    : null;
  const handlers = createHandlers({
    store,
    settings: { load: loadSettings, save: saveSettings },
    sync,
    clipboard,
    onSettingsChanged: () => {
      void lifecycle.rearm();
      void fillTriggers?.refreshTitle(); // menu title follows the UI language
    },
    ...(opts.hibpRangeUrl ? { hibpRangeUrl: opts.hibpRangeUrl } : {}),
    ...(opts.onUnlocked ? { onUnlocked: (pw: string) => opts.onUnlocked!(store, pw) } : {}),
    onStateChanged: () => {
      void (store.state().state === 'unlocked' ? lifecycle.rearm() : lifecycle.disarm());
    },
  });
  const unregister = registerRouter(handlers);
  const unregisterConsent = registerConsentListener();
  await lifecycle.rearm();

  return {
    store,
    dispose: () => {
      unregister();
      unregisterConsent();
      lifecycle.dispose();
    },
  };
}

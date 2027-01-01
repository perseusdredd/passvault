// iOS app: the vault core without any UI. The screens are SwiftUI (ios/App) and call window.pv.
import { installChromeShim } from '../../desktop/chrome-shim';
import { startAutofill } from './autofill';

const { invoke } = (globalThis as unknown as { __TAURI_INTERNALS__: { invoke(cmd: string, args?: object): Promise<unknown> } }).__TAURI_INTERNALS__;

try {
  await installChromeShim();
  // Imports after the shim: these modules read `chrome` at call time, but keep the order explicit.
  const [{ startBackground }, { createApi }] = await Promise.all([import('@/background'), import('./api')]);
  const { store } = await startBackground({ onUnlocked: () => { window.dispatchEvent(new Event('pv:unlocked')); } });
  // the auto-lock timer locks in here: the screens must follow
  const lock = store.lock.bind(store);
  store.lock = () => { lock(); void invoke('locked'); };
  startAutofill(store);
  (window as unknown as { pv: unknown }).pv = createApi();
  await invoke('ready');
} catch (e) {
  await invoke('failed', { message: e instanceof Error ? e.message : String(e) });
}

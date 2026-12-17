/**
 * "Fill with PassVault" triggers: a right-click menu entry and the `fill-form` keyboard command.
 * Both only ping the content script in the tab; it picks the field, asks the RPCs and fills,
 * so no secret ever travels through this path.
 */
import type { Dict } from '@/lib/i18n';

export const FILL_MENU_ID = 'pv-fill';
export const FILL_COMMAND = 'fill-form';
/** Message to the autofill content script. `via: 'menu'` = use the right-clicked element. */
export interface FillMessage { type: 'pv:fill'; via: 'menu' | 'command' }

export const FILL_DICT = { menuTitle: { tr: 'PassVault ile doldur', en: 'Fill with PassVault' } } as const satisfies Dict;
export const fillMenuTitle = (locale: unknown): string => FILL_DICT.menuTitle[locale === 'en' ? 'en' : 'tr'];

/** The slice of the chrome API used here; injected so tests run without a browser. */
export interface FillTriggerApi {
  contextMenus?: {
    removeAll(cb?: () => void): void;
    create(p: { id: string; title: string; contexts: ['editable'] }, cb?: () => void): void;
    onClicked: { addListener(fn: (info: { menuItemId: string | number; frameId?: number }, tab?: { id?: number }) => void): void };
  };
  commands?: {
    onCommand: { addListener(fn: (command: string, tab?: { id?: number }) => void): void };
  };
  tabs: { sendMessage(tabId: number, msg: FillMessage, opts?: { frameId?: number }): Promise<unknown> };
  action?: { openPopup?: () => Promise<void> };
  /** Set when chrome.runtime.lastError should be read (and so silenced) after a callback. */
  lastError?: () => unknown;
}

export function registerFillTriggers(
  api: FillTriggerApi,
  deps: { isUnlocked: () => boolean; locale: () => Promise<unknown> },
): { refreshTitle: () => Promise<void> } {
  const send = (tabId: number | undefined, msg: FillMessage, frameId?: number): void => {
    if (tabId === undefined || tabId < 0) return;
    if (!deps.isUnlocked()) {
      // Locked: nothing could be filled; open the popup so the user can unlock (Chrome 127+, best effort).
      void api.action?.openPopup?.().catch(() => {});
      return;
    }
    // No content script on chrome:// pages, the web store, or a tab loaded before install: ignore.
    api.tabs.sendMessage(tabId, msg, frameId === undefined ? undefined : { frameId }).catch(() => {});
  };

  // removeAll first: the menu survives service-worker restarts, a second create with the same id errors.
  const refreshTitle = async (): Promise<void> => {
    const menus = api.contextMenus;
    if (!menus) return;
    const title = fillMenuTitle(await deps.locale());
    menus.removeAll(() => menus.create({ id: FILL_MENU_ID, title, contexts: ['editable'] }, () => void api.lastError?.()));
  };

  api.contextMenus?.onClicked.addListener((info, tab) => {
    if (info.menuItemId === FILL_MENU_ID) send(tab?.id, { type: 'pv:fill', via: 'menu' }, info.frameId);
  });
  // No frameId for a shortcut: every frame gets it, only the one holding focus acts.
  api.commands?.onCommand.addListener((command, tab) => {
    if (command === FILL_COMMAND) send(tab?.id, { type: 'pv:fill', via: 'command' });
  });

  void refreshTitle();
  return { refreshTitle };
}

/** The real browser API, or null outside an extension (desktop shim has no tabs/menus). */
export function chromeFillTriggerApi(): FillTriggerApi | null {
  if (typeof chrome === 'undefined' || !chrome.tabs?.sendMessage) return null;
  return {
    contextMenus: chrome.contextMenus as unknown as FillTriggerApi['contextMenus'],
    commands: chrome.commands,
    tabs: chrome.tabs as unknown as FillTriggerApi['tabs'],
    action: chrome.action as unknown as FillTriggerApi['action'],
    lastError: () => chrome.runtime.lastError,
  };
}

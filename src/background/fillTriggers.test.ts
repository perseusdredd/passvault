import { describe, expect, it, vi } from 'vitest';
import { FILL_COMMAND, FILL_MENU_ID, fillMenuTitle, registerFillTriggers, type FillTriggerApi } from './fillTriggers';

function fakeApi() {
  const created: Array<{ id: string; title: string; contexts: string[] }> = [];
  let onClicked: Parameters<NonNullable<FillTriggerApi['contextMenus']>['onClicked']['addListener']>[0] = () => {};
  let onCommand: Parameters<NonNullable<FillTriggerApi['commands']>['onCommand']['addListener']>[0] = () => {};
  const sendMessage = vi.fn(async () => undefined);
  const openPopup = vi.fn(async () => undefined);
  const api: FillTriggerApi = {
    contextMenus: {
      removeAll: (cb) => { created.length = 0; cb?.(); },
      create: (p, cb) => { created.push(p); cb?.(); },
      onClicked: { addListener: (fn) => { onClicked = fn; } },
    },
    commands: { onCommand: { addListener: (fn) => { onCommand = fn; } } },
    tabs: { sendMessage },
    action: { openPopup },
  };
  return { api, created, sendMessage, openPopup, click: (...a: Parameters<typeof onClicked>) => onClicked(...a), command: (...a: Parameters<typeof onCommand>) => onCommand(...a) };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('registerFillTriggers', () => {
  it('creates one editable-only menu entry in the UI language and retitles without duplicating', async () => {
    const f = fakeApi();
    let locale = 'tr';
    const t = registerFillTriggers(f.api, { isUnlocked: () => true, locale: async () => locale });
    await flush();
    expect(f.created).toEqual([{ id: FILL_MENU_ID, title: 'PassVault ile doldur', contexts: ['editable'] }]);
    locale = 'en';
    await t.refreshTitle();
    expect(f.created).toEqual([{ id: FILL_MENU_ID, title: 'Fill with PassVault', contexts: ['editable'] }]);
    expect(fillMenuTitle(undefined)).toBe('PassVault ile doldur');
  });

  it('menu click pings the clicked frame; the command pings the whole tab', async () => {
    const f = fakeApi();
    registerFillTriggers(f.api, { isUnlocked: () => true, locale: async () => 'en' });
    f.click({ menuItemId: FILL_MENU_ID, frameId: 3 }, { id: 7 });
    f.command(FILL_COMMAND, { id: 7 });
    expect(f.sendMessage.mock.calls).toEqual([
      [7, { type: 'pv:fill', via: 'menu' }, { frameId: 3 }],
      [7, { type: 'pv:fill', via: 'command' }, undefined],
    ]);
  });

  it('ignores other menu ids, other commands and tabs without an id', () => {
    const f = fakeApi();
    registerFillTriggers(f.api, { isUnlocked: () => true, locale: async () => 'en' });
    f.click({ menuItemId: 'other' }, { id: 1 });
    f.command('other', { id: 1 });
    f.command(FILL_COMMAND, undefined);
    f.command(FILL_COMMAND, { id: -1 });
    expect(f.sendMessage).not.toHaveBeenCalled();
  });

  it('locked vault: opens the popup instead of pinging the page', () => {
    const f = fakeApi();
    registerFillTriggers(f.api, { isUnlocked: () => false, locale: async () => 'en' });
    f.command(FILL_COMMAND, { id: 7 });
    expect(f.sendMessage).not.toHaveBeenCalled();
    expect(f.openPopup).toHaveBeenCalledOnce();
  });

  it('a tab without the content script does not throw', async () => {
    const f = fakeApi();
    f.sendMessage.mockRejectedValueOnce(new Error('Receiving end does not exist'));
    registerFillTriggers(f.api, { isUnlocked: () => true, locale: async () => 'en' });
    f.command(FILL_COMMAND, { id: 7 });
    await flush();
    expect(f.sendMessage).toHaveBeenCalledOnce();
  });
});

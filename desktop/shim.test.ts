import { describe, expect, it } from 'vitest';

describe('desktop shell: background + shim end to end', () => {
  it('create vault, save item, lock, unlock via runtime.sendMessage', async () => {
    const mem = new Map<string, string>();
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v),
    };
    (globalThis as unknown as { window: unknown }).window = globalThis;
    const { installChromeShim } = await import('./chrome-shim');
    await installChromeShim();
    const { startBackground } = await import('@/background');
    const { dispose } = await startBackground();
    const call = (method: string, payload: object = {}) =>
      chrome.runtime.sendMessage({ __passvault: true, method, payload }) as Promise<any>;

    expect((await call('vault.state')).state).toBe('uninitialized');
    expect((await call('vault.create', { masterPassword: 'pw-1' })).ok).toBe(true);
    const saved = await call('items.save', { item: {
      id: '', type: 'login', title: 'Site', vaultId: '', tags: [], favorite: false, archived: false, trashed: false,
      createdAt: 0, updatedAt: 0, uris: [], sections: [{ id: 's', fields: [{ id: 'password', label: 'p', kind: 'password', value: 'x' }] }],
    } });
    await call('vault.lock');
    expect((await call('vault.unlock', { masterPassword: 'pw-1' })).ok).toBe(true);
    expect((await call('secret.reveal', { id: saved.id, fieldId: 'password' })).value).toBe('x');
    dispose();
  }, 30000);
});

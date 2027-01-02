import { beforeAll, describe, expect, it } from 'vitest';
import type { VaultItem } from '@core/models/item';
import { readdirSync, readFileSync } from 'node:fs';
import type { Draft } from './api';

const MASTER = 'correct horse battery';
let call: <T = any>(method: string, args?: object) => Promise<T>;
let raw: (method: string, args?: object) => Promise<any>;

beforeAll(async () => {
  const mem = new Map<string, string>();
  const g = globalThis as Record<string, unknown>;
  g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  g.window = globalThis;
  g.dispatchEvent ??= () => true;
  const { installChromeShim } = await import('../../desktop/chrome-shim');
  await installChromeShim();
  const { startBackground } = await import('@/background');
  await startBackground();
  const api = (await import('./api')).createApi();
  call = async (method, args = {}) => {
    const r = JSON.parse(await api.call(method, JSON.stringify(args)));
    if (r.error !== undefined) throw new Error(r.error);
    return r.ok;
  };
  raw = (method, payload = {}) => chrome.runtime.sendMessage({ __passvault: true, method, payload }) as Promise<any>;
  expect((await call('ui.boot')).state).toBe('uninitialized');
  await call('vault.create', { masterPassword: MASTER });
}, 60_000);

const save = async (title: string, change: (d: Draft) => void = () => {}, type = 'login') => {
  const draft = await call<Draft>('ui.newDraft', { type });
  draft.title = title;
  change(draft);
  return call<{ id?: string; errors: Record<string, string> }>('ui.save', { draft });
};

describe('iOS core API', () => {
  it('has every text and method the Swift screens ask for', async () => {
    const dir = new URL('../App/', import.meta.url);
    const code = readdirSync(dir).filter((f) => f.endsWith('.swift')).map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');
    const { strings } = await call('ui.boot');
    const keys = [...code.matchAll(/\bt\(((?:[^()[]|\([^()]*\))*)/g)].flatMap((m) => [...m[1]!.matchAll(/"([^"\\]+)"/g)].map((k) => k[1]!)).filter((k) => !['tr', 'en', 'passphrase'].includes(k));
    expect(keys.length).toBeGreaterThan(150);
    expect([...new Set(keys)].filter((k) => !(k in strings))).toEqual([]);
    const methods = new Set([...code.matchAll(/(?:call|run|check|change|answer|act)\("([a-z]+\.\w+)"/g)].map((m) => m[1]!));
    const known = readFileSync(new URL('./api.ts', import.meta.url), 'utf8') + readFileSync(new URL('../../src/lib/rpc.ts', import.meta.url), 'utf8');
    expect([...methods].filter((m) => !known.includes(`'${m}':`))).toEqual([]);
  });

  it('saves a new login and shows it in the list and the detail', async () => {
    const { id } = await save('Example', (d) => {
      d.uris[0]!.href = 'https://example.com';
      d.sections[0]!.fields[0]!.value = 'ada';
      d.sections[0]!.fields[1]!.value = 'pw-1';
      d.totp = 'GEZDGNBVGY3TQOJQ';
      d.tags = 'iş, ev';
    });
    const list = await call('ui.list', { query: 'exam' });
    expect(list.groups.flatMap((g: any) => g.items)).toMatchObject([{ id, title: 'Example', subtitle: 'ada', otp: true }]);
    expect(list.tags).toEqual(['ev', 'iş']);
    const d = await call('ui.detail', { id });
    expect(d.sections[0].rows).toMatchObject([{ label: 'Kullanıcı adı', value: 'ada', secret: false }, { label: 'Parola', value: 'pw-1', secret: true }]);
    expect(d.sites[0]).toMatchObject({ display: 'example.com', href: 'https://example.com/' });
    expect(d.hasOtp).toBe(true);
    expect(await call('ui.copyValue', { id, what: 'main' })).toEqual({ text: 'pw-1', name: 'Parola' });
    expect((await call('ui.copyValue', { id, what: 'code' })).text).toMatch(/^\d{6}$/);
  });

  it('reports field errors and saves nothing', async () => {
    const r = await save('', (d) => { d.uris[0]!.href = 'javascript:1'; d.totp = '!!'; });
    expect(Object.keys(r.errors).sort()).toEqual(['title', 'totp', 'uri']);
    expect(r.id).toBeUndefined();
  });

  it('editing, favorite and archive keep the passkey, attachments and concealed flags', async () => {
    const passkey = { credentialId: 'c', rpId: 'example.com', userHandle: 'u', userName: 'ada', privateKey: 'k', publicKey: 'p', signCount: 0, createdAt: 1 };
    const { id } = await save('Key');
    const before: VaultItem = (await raw('items.get', { id })).item;
    await raw('items.save', { item: { ...before, passkey } });
    await call('ui.attachAdd', { itemId: id, name: 'a.txt', mime: 'text/plain', dataB64: btoa('hello') });
    const draft = await call<Draft>('ui.draft', { id });
    draft.title = 'Key 2';
    await call('ui.save', { draft });
    await call('ui.flag', { id, favorite: true });
    await call('ui.flag', { id, archived: true });
    const after: VaultItem = (await raw('items.get', { id })).item;
    expect(after).toMatchObject({ title: 'Key 2', favorite: true, archived: true, passkey });
    expect(after.attachments?.[0]?.dataB64).toBe(btoa('hello'));
    expect(after.sections).toEqual(before.sections);
    expect(JSON.stringify(await call('ui.detail', { id }))).not.toContain('"privateKey"');
  });

  it('a password that a sync brought while the editor was open is not put back', async () => {
    const { id } = await save('Bank', (d) => { d.sections[0]!.fields[1]!.value = 'old-pw'; });
    const draft = await call<Draft>('ui.draft', { id });
    const cur: VaultItem = (await raw('items.get', { id })).item;
    await raw('items.save', { item: { ...cur, sections: cur.sections.map((s) => ({ ...s, fields: s.fields.map((f) => (f.kind === 'password' ? { ...f, value: 'NEW-pw' } : f)) })) } });
    draft.notes = 'branch phone';
    await call('ui.save', { draft });
    const after: VaultItem = (await raw('items.get', { id })).item;
    expect([after.notes, after.sections[0]!.fields[1]!.value]).toEqual(['branch phone', 'NEW-pw']);
  });

  it('an edit of an item that is gone is refused, not saved as new', async () => {
    const { id } = await save('Gone');
    const draft = await call<Draft>('ui.draft', { id });
    await raw('items.delete', { id, hard: true });
    await expect(call('ui.save', { draft })).rejects.toThrow('Bu öğe artık yok.');
  });

  it('accepts a scanned 2FA link only', async () => {
    const uri = 'otpauth://totp/x?secret=GEZDGNBV';
    expect(await call('ui.otpText', { text: ` ${uri} ` })).toEqual({ totp: uri });
    for (const text of ['https://example.com', 'GEZDGNBVGY3TQOJQ', 'otpauth-migration://offline?data=x']) await expect(call('ui.otpText', { text })).rejects.toThrow();
  });

  it('finds and ignores audit issues', async () => {
    const { id } = await save('Weak', (d) => { d.sections[0]!.fields[1]!.value = '123'; });
    const has = (r: any) => r.sections.some((s: any) => s.category === 'weak' && s.rows.some((x: any) => x.itemId === id));
    expect(has(await call('ui.watchtower'))).toBe(true);
    const r = await call('ui.wtIgnore', { category: 'weak', itemId: id, on: true });
    expect(has(r)).toBe(false);
    expect(r.ignored).toMatchObject([{ itemId: id, title: 'Weak' }]);
  });

  it('exports encrypted and imports it back without duplicates', async () => {
    await expect(call('ui.export', { format: 'encrypted', password: 'short' })).rejects.toThrow();
    const { text } = await call('ui.export', { format: 'encrypted', password: 'long enough' });
    const file = { name: 'x.json', mime: 'application/json', dataB64: btoa(text) };
    expect((await call('ui.importFile', file)).needPassword).toBe(true);
    await expect(call('ui.importUnlock', { password: 'wrong' })).rejects.toThrow();
    expect((await call('ui.importUnlock', { password: 'long enough' })).count).toBeGreaterThan(1);
    expect((await call('ui.importConfirm')).text).toMatch(/^0 /);
  });

  it('switches language, locks, and explains a wrong password', async () => {
    await call('ui.settings', { patch: { locale: 'en' } });
    expect((await call('ui.boot')).strings['unlock.button']).toBe('Unlock');
    await call('ui.lock');
    await expect(call('ui.list')).rejects.toThrow('vault is locked');
    await expect(call('ui.unlock', { password: 'nope' })).rejects.toThrow('Incorrect master password.');
    expect(await call('ui.unlock', { password: MASTER })).toEqual({ failed: 1 });
  });
}, 60_000);

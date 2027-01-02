import { loginField } from '@core/models/login';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cryptoEngine } from '@core/crypto/engine';
import { MAX_PUSH_CHARS, pushBody } from '@core/sync/client';
import { MemStorage } from '@core/vault/memStorage';
import { PassVaultStore } from '@core/vault/store';
import type { VaultItem } from '@core/models/item';
import { DEFAULT_SETTINGS } from '@core/models/settings';
import type { RpcMethod, RpcReq, SenderContext } from '@/lib/rpc';
import type { ConsentRequest, ConsentResult } from '@/lib/consent';
import { cancelConsent, requestConsent } from './consent';
import { createHandlers } from './handlers';
import type { SyncService } from './sync';
import { CONTENT_ALLOWED, classifySender, dispatch, isRpcError } from './router';

const fastKdf = () => ({ ...cryptoEngine.newKdfParams(), algo: 'pbkdf2' as const, iterations: 1000 });

function installFakeChrome() {
  const data: Record<string, unknown> = {};
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      local: {
        get: async (k: string) => (k in data ? { [k]: structuredClone(data[k]) } : {}),
        set: async (o: Record<string, unknown>) => {
          Object.assign(data, structuredClone(o));
        },
        remove: async (k: string) => {
          delete data[k];
        },
      },
    },
  };
}

async function setup() {
  installFakeChrome();
  const store = new PassVaultStore(new MemStorage(), { newKdf: fastKdf });
  await store.init();
  const handlers = createHandlers({ store });
  const callAs =
    (sender: SenderContext | undefined) =>
    <M extends RpcMethod>(method: M, payload: RpcReq<M>) =>
      dispatch(handlers, { __passvault: true, method, payload }, sender) as Promise<any>;
  const call = callAs({ kind: 'extension' });
  return { store, handlers, call, callAs };
}

const item = (): VaultItem => ({
  id: '',
  type: 'login',
  title: 'Example',
  vaultId: '',
  tags: [],
  favorite: false,
  archived: false,
  trashed: false,
  createdAt: 0,
  updatedAt: 0,
  uris: [{ href: 'https://example.com', match: 'domain' }],
  sections: [{ id: 's', fields: [{ id: 'pw', label: 'Password', kind: 'password', value: 'p@ss-w0rd' }] }],
});

describe('background handlers via dispatch', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });

  it('create then unlock (correct ok, wrong fails)', async () => {
    const { call } = ctx;
    expect((await call('vault.state', {})).state).toBe('uninitialized');
    const created = await call('vault.create', { masterPassword: 'master-1' });
    expect(created.ok).toBe(true);
    expect(typeof created.secretKey).toBe('string');
    await call('vault.lock', {});
    expect((await call('vault.state', {})).state).toBe('locked');
    expect((await call('vault.unlock', { masterPassword: 'wrong' })).ok).toBe(false);
    expect((await call('vault.unlock', { masterPassword: 'master-1' })).ok).toBe(true);
    expect((await call('vault.state', {})).state).toBe('unlocked');
  });

  it('save, list, get, reveal', async () => {
    const { call } = ctx;
    await call('vault.create', { masterPassword: 'm' });
    const saved = await call('items.save', { item: item() });
    expect(saved.ok).toBe(true);
    const list = await call('items.list', {});
    expect(list.items).toHaveLength(1);
    expect(list.items[0].title).toBe('Example');
    const got = await call('items.get', { id: saved.id });
    expect(got.item.title).toBe('Example');
    expect((await call('secret.reveal', { id: saved.id, fieldId: 'pw' })).value).toBe('p@ss-w0rd');
    expect((await call('items.forOrigin', { origin: 'https://www.example.com' })).items).toHaveLength(1);
    expect((await call('totp.now', { id: saved.id })).code).toBeNull();
  });

  it('generator.password', async () => {
    const r = await ctx.call('generator.password', { kind: 'password', length: 24 });
    expect(r.password).toHaveLength(24);
  });

  it('settings get default, set, get', async () => {
    const { call } = ctx;
    expect((await call('settings.get', {})).settings).toEqual(DEFAULT_SETTINGS);
    expect(
      (await call('settings.set', { patch: { autoLockMinutes: 5, sync: { enabled: true, pollSeconds: 60 } } })).ok,
    ).toBe(true);
    const s = (await call('settings.get', {})).settings;
    expect(s.autoLockMinutes).toBe(5);
    expect(s.sync.enabled).toBe(true);
    expect(s.theme).toBe('system');
  });

  it('locked item call returns typed error, does not throw', async () => {
    const { call } = ctx;
    await call('vault.create', { masterPassword: 'm' });
    await call('vault.lock', {});
    const r = await call('items.list', {});
    expect(isRpcError(r)).toBe(true);
    expect(r.locked).toBe(true);
  });

  it('account.emergencyKit: unlocked returns sk (+accountId), locked gives the locked error', async () => {
    const { call } = ctx;
    const created = await call('vault.create', { masterPassword: 'm' });
    const st = (globalThis as any).chrome.storage.local;
    await st.set({ 'pv:sk': 'SK-test-value' });
    expect(await call('account.emergencyKit', {})).toEqual({ secretKey: 'SK-test-value', accountId: null });
    await st.set({ 'pv:sync': { serverUrl: 'http://srv.test/', accountId: 'acc-1', token: 't' } });
    expect(await call('account.emergencyKit', {})).toEqual({ secretKey: 'SK-test-value', accountId: 'acc-1' });
    expect(created.ok).toBe(true);
    await call('vault.lock', {});
    const r = await call('account.emergencyKit', {});
    expect(isRpcError(r)).toBe(true);
    expect(r.locked).toBe(true);
  });

  it('rejects bad envelopes and unknown methods', async () => {
    const ext: SenderContext = { kind: 'extension' };
    const a = await dispatch(ctx.handlers, { nope: 1 }, ext);
    expect(isRpcError(a)).toBe(true);
    const b = await dispatch(ctx.handlers, { __passvault: true, method: 'x.y', payload: {} }, ext);
    expect(isRpcError(b)).toBe(true);
  });

  it('refuses calls with no sender (fail closed)', async () => {
    const r = await dispatch(ctx.handlers, { __passvault: true, method: 'vault.state', payload: {} });
    expect(isRpcError(r)).toBe(true);
  });

  describe('sender policy (H1)', () => {
    const content = (origin: string): SenderContext => ({ kind: 'content', origin, tabId: 1 });

    it('blocks content senders from privileged methods', async () => {
      const { call, callAs } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      const saved = await call('items.save', { item: item() });
      const c = callAs(content('https://example.com'));
      for (const r of [
        await c('vault.unlock', { masterPassword: 'm' }),
        await c('vault.lock', {}),
        await c('items.get', { id: saved.id }),
        await c('items.list', {}),
        await c('settings.set', { patch: { autoLockMinutes: 0 } }),
        await c('vaults.list', {}),
        await c('items.import', { items: [item()] }),
      ]) {
        expect(isRpcError(r)).toBe(true);
        expect(r.error).toBe('not authorized');
      }
      expect((await call('vault.state', {})).state).toBe('unlocked');
      expect((await call('settings.get', {})).settings.autoLockMinutes).toBe(DEFAULT_SETTINGS.autoLockMinutes);
    });

    it('every method outside the content allowlist refuses a content sender (new RPCs included)', async () => {
      const { call, callAs } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      const methods = Object.keys(createHandlers({ store: new PassVaultStore(new MemStorage(), { newKdf: fastKdf }) }))
        .filter((m) => !CONTENT_ALLOWED.has(m));
      expect(methods).toEqual(expect.arrayContaining(['account.relogin', 'account.signOutSync', 'account.signOutOthers', 'trash.empty', 'items.import']));
      const c = callAs(content('https://example.com'));
      for (const m of methods) {
        const r = await c(m as RpcMethod, {} as never).catch((e: unknown) => e);
        expect(isRpcError(r) && r.error === 'not authorized', m).toBe(true);
      }
      expect((await call('vault.state', {})).state).toBe('unlocked');
    });

    it('secret.reveal: refused for non-matching origin, allowed for matching', async () => {
      const { call, callAs } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      const saved = await call('items.save', { item: item() });
      const bad = await callAs(content('https://evil.test'))('secret.reveal', { id: saved.id, fieldId: 'pw' });
      expect(isRpcError(bad)).toBe(true);
      expect(JSON.stringify(bad)).not.toContain('p@ss-w0rd');
      // by meaning: the field id is 'pw', as random as the ids of imported items
      const page = callAs(content('https://www.example.com'));
      expect((await page('secret.reveal', { id: saved.id, fieldId: 'password' })).value).toBe('p@ss-w0rd');
      expect((await page('secret.reveal', { id: saved.id, fieldId: 'pw' })).value).toBeNull();
    });

    it('totp.now is origin-bound for content senders', async () => {
      const { call, callAs } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      const saved = await call('items.save', { item: item() });
      expect(isRpcError(await callAs(content('https://evil.test'))('totp.now', { id: saved.id }))).toBe(true);
      expect((await callAs(content('https://example.com'))('totp.now', { id: saved.id })).code).toBeNull();
    });

    it('items.forOrigin ignores payload origin for content senders', async () => {
      const { call, callAs } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      await call('items.save', { item: item() });
      const c = callAs(content('https://evil.test'));
      expect((await c('items.forOrigin', { origin: 'https://example.com' })).items).toHaveLength(0);
    });

    it('never-fill sites get no logins or profiles', async () => {
      const { call, callAs } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      await call('items.save', { item: item() });
      await call('settings.set', { patch: { neverFillSites: ['example.com'] } });
      const c = callAs(content('https://login.example.com'));
      expect((await c('items.forOrigin', { origin: 'https://login.example.com' })).items).toHaveLength(0);
      expect((await c('fill.profiles', {})).items).toHaveLength(0);
      // security review: an origin-matched id still gets no secret, no TOTP, no save prompt
      const id = (await call('items.list', {})).items[0].id;
      expect(isRpcError(await c('secret.reveal', { id, fieldId: 'password' }))).toBe(true);
      expect(isRpcError(await c('totp.now', { id }))).toBe(true);
      expect(isRpcError(await callAs({ kind: 'content', origin: 'https://login.example.com', tabId: 3 } as SenderContext)(
        'credentials.stage', { username: 'u', password: 'p' }))).toBe(true);
      await call('settings.set', { patch: { neverFillSites: [] } });
      expect((await c('items.forOrigin', { origin: 'https://login.example.com' })).items).toHaveLength(1);
      expect(isRpcError(await c('secret.reveal', { id, fieldId: 'password' }))).toBe(false);
      expect(isRpcError(await c('totp.now', { id }))).toBe(false);
    });

    it('passkey.get uses the sender origin, not the payload origin', async () => {
      const { call, callAs } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      const r = await callAs(content('https://evil.test'))('passkey.get', {
        origin: 'https://bank.com',
        options: { challenge: 'AAAA', rpId: 'bank.com' },
      });
      expect(r.ok).toBe(false);
      expect(r.error).toBe('declined');
    });

    it('passkey silent/conditional mediation is declined; errors are generic', async () => {
      const { call, callAs } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      const c = callAs(content('https://example.com'));
      const silent = await c('passkey.get', { origin: 'x', options: { challenge: 'AAAA', mediation: 'silent' } });
      expect(silent).toEqual({ ok: false, error: 'declined' });
      const cond = await c('passkey.create', { origin: 'x', options: { mediation: 'conditional' } });
      expect(cond).toEqual({ ok: false, error: 'declined' });
      const broken = await c('passkey.create', { origin: 'x', options: {} });
      expect(broken.ok).toBe(false);
      expect(['declined', 'error']).toContain(broken.error);
    });

    it('extension-page sender can call everything', async () => {
      const { call } = ctx;
      expect((await call('vault.create', { masterPassword: 'm' })).ok).toBe(true);
      const saved = await call('items.save', { item: item() });
      expect((await call('items.get', { id: saved.id })).item.title).toBe('Example');
      expect((await call('items.list', {})).items).toHaveLength(1);
      expect((await call('vaults.list', {})).vaults.length).toBeGreaterThan(0);
      expect((await call('secret.reveal', { id: saved.id, fieldId: 'pw' })).value).toBe('p@ss-w0rd');
      expect((await call('settings.set', { patch: { autoLockMinutes: 7 } })).ok).toBe(true);
      expect((await call('items.import', { items: [{ ...item(), title: 'Imported' }] })).imported).toBe(1);
      expect((await call('vault.lock', {})).ok).toBe(true);
    });
  });

  describe('tags', () => {
    it('renames (merging into an existing tag) and deletes a tag across all items, trash included', async () => {
      const { call } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      const a = await call('items.save', { item: { ...item(), title: 'A', tags: ['work', 'dev'] } });
      const b = await call('items.save', { item: { ...item(), title: 'B', tags: ['Work'.toLowerCase()] } });
      const c = await call('items.save', { item: { ...item(), title: 'C', tags: ['home'] } });
      await call('items.delete', { id: b.id });
      const tagsOf = async (id: string) => (await call('items.get', { id })).item!.tags;

      expect(await call('tags.rename', { from: ' WORK ', to: 'Dev' })).toEqual({ ok: true, changed: 2 });
      expect(await tagsOf(a.id)).toEqual(['dev']); // merged, no duplicate
      expect(await tagsOf(b.id)).toEqual(['dev']); // trashed item too
      expect(await tagsOf(c.id)).toEqual(['home']);
      expect((await call('tags.rename', { from: 'dev', to: 'a,b' })).ok).toBe(false);
      expect((await call('tags.rename', { from: 'dev', to: '  ' })).ok).toBe(false);

      expect(await call('tags.delete', { tag: 'dev' })).toEqual({ ok: true, changed: 2 });
      expect(await tagsOf(a.id)).toEqual([]);
      expect(await call('tags.delete', { tag: 'nope' })).toEqual({ ok: true, changed: 0 });
    });
  });

  it('counter-based 2FA: each next code moves the saved counter, in the OTP field of an imported item too', async () => {
    const { call } = ctx;
    await call('vault.create', { masterPassword: 'm' });
    const uri = 'otpauth://hotp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&counter=0';
    const { id } = await call('items.save', { item: { ...item(), sections: [{ id: 's', fields: [{ id: 'o', label: 'otp', kind: 'otp' as const, value: uri }] }] } });
    expect(await call('totp.now', { id })).toMatchObject({ code: '755224', hotp: true });
    expect(await call('totp.next', { id })).toEqual({ code: '287082' });
    expect(await call('totp.next', { id })).toEqual({ code: '359152' });
    expect(await call('totp.now', { id })).toMatchObject({ code: '359152' });
    // used codes leave no versions behind (they would push old passwords out), and an old version does not bring used codes back
    expect(await ctx.store.listHistory(id)).toEqual([]);
    const cur = (await ctx.store.getItem(id))!;
    await call('items.save', { item: { ...cur, title: 'renamed' } });
    await call('totp.next', { id });
    await ctx.store.restoreVersion(id, 0);
    const back = (await ctx.store.getItem(id))!;
    expect([back.title, back.sections[0]!.fields[0]!.value]).toEqual([cur.title, uri.replace('counter=0', 'counter=3')]);
  });

  describe('import de-duplication', () => {
    it('skips items whose content is already in the vault or earlier in the same file', async () => {
      const { call } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      await call('items.save', { item: { ...item(), title: 'Existing' } });
      const file = [{ ...item(), title: 'Existing' }, { ...item(), title: 'New' }, { ...item(), title: 'New' }, { ...item(), title: 'Other' }];
      expect(await call('items.import', { items: file })).toEqual({ imported: 2, skipped: 2 });
      expect(await call('items.import', { items: file })).toEqual({ imported: 0, skipped: 4 });
      expect((await call('items.list', {})).items.map((i: { title: string }) => i.title).sort()).toEqual(['Existing', 'New', 'Other']);
      // a changed password is new content: imported
      const changed = { ...item(), title: 'Existing', sections: [{ id: 's', fields: [{ id: 'p', label: 'Password', kind: 'password' as const, value: 'changed' }] }] };
      expect((await call('items.import', { items: [changed] })).imported).toBe(1);
    });
    it('of an archived and a live copy in one file, the live one is kept', async () => {
      const { call } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      expect(await call('items.import', { items: [{ ...item(), archived: true }, { ...item(), archived: false }] })).toEqual({ imported: 1, skipped: 1 });
      expect((await ctx.store.getItem((await ctx.store.listItems())[0]!.id))!.archived).toBe(false);
    });
    it('files over the sync limit stay out, their items come in; without sync everything does', async () => {
      const { call } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      const big = (n: number) => ({ ...item(), title: `Scan ${n}`, attachments: [{ id: `f${n}`, name: 'scan.pdf', mime: 'application/pdf', size: 3_300_000, dataB64: 'A'.repeat(4_400_000), createdAt: 1 }] });
      await (globalThis as any).chrome.storage.local.set({ 'pv:sync': { serverUrl: 'http://localhost:1', accountId: 'a', token: 't' } });
      expect(await call('items.import', { items: [big(1), big(2), big(3)] })).toEqual({ imported: 3, skipped: 0, filesLeft: ['Scan 3: scan.pdf'] });
      expect(pushBody((await ctx.store.exportBlob())!).length).toBeLessThan(MAX_PUSH_CHARS); // it still syncs
      await (globalThis as any).chrome.storage.local.remove('pv:sync');
      expect(await call('items.import', { items: [big(4)] })).toEqual({ imported: 1, skipped: 0 });
    });
    it('the same file again adds no second copy; once there is room it brings the files that were left out', async () => {
      const { call, store } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      const big = (n: number) => ({ ...item(), title: `Scan ${n}`, attachments: [{ id: `f${n}`, name: 'scan.pdf', mime: 'application/pdf', size: 3_300_000, dataB64: 'A'.repeat(4_400_000), createdAt: 1 }] });
      await (globalThis as any).chrome.storage.local.set({ 'pv:sync': { serverUrl: 'http://localhost:1', accountId: 'a', token: 't' } });
      const file = [big(1), big(2), big(3)];
      await call('items.import', { items: file });
      expect(await call('items.import', { items: file })).toEqual({ imported: 0, skipped: 3, filesLeft: ['Scan 3: scan.pdf'] });
      await (globalThis as any).chrome.storage.local.remove('pv:sync');
      expect(await call('items.import', { items: file })).toEqual({ imported: 1, skipped: 2 });
      const all = await Promise.all((await store.listItems()).map((m) => store.getItem(m.id)));
      expect(all.map((i) => [i!.title, i!.attachments?.length]).sort()).toEqual([['Scan 1', 1], ['Scan 2', 1], ['Scan 3', 1]]);
    });
    it('files do not take the room of the items that follow them', async () => {
      const { call, store } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      await (globalThis as any).chrome.storage.local.set({ 'pv:sync': { serverUrl: 'http://localhost:1', accountId: 'a', token: 't' } });
      const big = (n: number, len: number) => ({ ...item(), title: `Scan ${n}`, attachments: [{ id: `f${n}`, name: 'scan.pdf', mime: 'application/pdf', size: (len / 4) * 3, dataB64: 'A'.repeat(len), createdAt: 1 }] });
      const notes = Array.from({ length: 30 }, (_, n) => ({ ...item(), title: `Note ${n}`, notes: 'x'.repeat(60_000) }));
      const r = await call('items.import', { items: [big(1, 4_400_000), big(2, 4_400_000), big(3, 2_800_000), ...notes] });
      expect(r).toEqual({ imported: 33, skipped: 0, filesLeft: ['Scan 3: scan.pdf'] });
      expect(pushBody((await store.exportBlob())!).length).toBeLessThan(MAX_PUSH_CHARS);
      await (globalThis as any).chrome.storage.local.remove('pv:sync');
    });
  });

  describe('import/save trust (M8)', () => {
    it('items.import assigns fresh ids and strips history/timestamps', async () => {
      const { call, store } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      const first = await call('items.save', { item: item() });
      const evil = {
        ...item(),
        id: first.id,
        createdAt: 1,
        updatedAt: 99999999999999,
        history: [{ at: 1, snapshot: { forged: true } }],
      } as unknown as VaultItem;
      const r = await call('items.import', { items: [{ ...evil, title: 'evil-1' }, { ...evil, title: 'evil-2' }] });
      expect(r.imported).toBe(2);
      const list = await call('items.list', {});
      expect(list.items).toHaveLength(3);
      expect(new Set(list.items.map((i: { id: string }) => i.id)).size).toBe(3);
      for (const m of list.items) {
        const full = await store.getItem(m.id);
        expect(full?.history ?? []).toHaveLength(0);
        expect(full!.updatedAt).toBeLessThan(99999999999999);
      }
      expect((await call('items.get', { id: first.id })).item.title).toBe('Example');
    });

    it('items.save ignores caller-supplied history on new items', async () => {
      const { call, store } = ctx;
      await call('vault.create', { masterPassword: 'm' });
      const forged = { ...item(), history: [{ at: 1, snapshot: { forged: true } }] } as unknown as VaultItem;
      const saved = await call('items.save', { item: forged });
      expect((await store.getItem(saved.id))?.history ?? []).toHaveLength(0);
    });
  });

  it('vault.unlock reports wrong master passwords tried since the last unlock, once', async () => {
    const { call } = ctx;
    await call('vault.create', { masterPassword: 'right-pw' });
    await call('vault.lock', {});
    expect(await call('vault.unlock', { masterPassword: 'nope-1' })).toMatchObject({ ok: false });
    expect(await call('vault.unlock', { masterPassword: 'nope-2' })).toMatchObject({ ok: false });
    expect(await call('vault.unlock', { masterPassword: 'right-pw' })).toEqual({ ok: true, failed: 2 });
    await call('vault.lock', {});
    expect(await call('vault.unlock', { masterPassword: 'right-pw' })).toEqual({ ok: true });
  });

  it('items.passwordUses counts other live logins with the same password', async () => {
    const { call } = ctx;
    await call('vault.create', { masterPassword: 'm' });
    const withPw = (title: string, pw: string, extra = {}) => ({ ...item(), title, ...extra,
      sections: [{ id: 'main', fields: [{ id: 'password', label: 'Password', kind: 'password' as const, value: pw, concealed: true }] }] });
    const a = await call('items.save', { item: withPw('A', 'same-pw') });
    await call('items.save', { item: withPw('B', 'same-pw') });
    await call('items.save', { item: withPw('C', 'other-pw') });
    await call('items.save', { item: withPw('Card', 'same-pw', { type: 'creditCard' }) }); // a card's CVV/PIN is not a site password
    const t = await call('items.save', { item: withPw('T', 'same-pw') });
    await call('items.delete', { id: t.id }); // trashed: not counted
    expect(await call('items.passwordUses', { password: 'same-pw' })).toEqual({ count: 2 });
    expect(await call('items.passwordUses', { password: 'same-pw', exceptId: a.id })).toEqual({ count: 1 });
    expect(await call('items.passwordUses', { password: 'nope' })).toEqual({ count: 0 });
    expect(await call('items.passwordUses', { password: '' })).toEqual({ count: 0 });
    await call('vault.lock', {});
    expect((await call('items.passwordUses', { password: 'same-pw' })).locked).toBe(true);
  });

  it('items.history + items.restore', async () => {
    const { call } = ctx;
    await call('vault.create', { masterPassword: 'm' });
    const saved = await call('items.save', { item: item() });
    const got = (await call('items.get', { id: saved.id })).item;
    await call('items.save', { item: { ...got, title: 'Changed' } });
    const h = await call('items.history', { id: saved.id });
    expect(h.versions).toHaveLength(1);
    expect((await call('items.restore', { id: saved.id, index: h.versions[0].index })).ok).toBe(true);
    expect((await call('items.get', { id: saved.id })).item.title).toBe('Example');
    await call('vault.lock', {});
    expect((await call('items.history', { id: saved.id })).locked).toBe(true);
  });

  it('items.clearHistory drops every earlier version of that item only, without a new snapshot', async () => {
    const { call, store } = ctx;
    await call('vault.create', { masterPassword: 'm' });
    const a = await call('items.save', { item: item() });
    const b = await call('items.save', { item: { ...item(), title: 'Other' } });
    for (const t of ['v2', 'v3']) {
      const got = (await call('items.get', { id: a.id })).item;
      await call('items.save', { item: { ...got, title: t, sections: [{ id: 'main', fields: [{ id: 'password', label: 'Password', kind: 'password', value: `old-${t}`, concealed: true }] }] } });
    }
    const gotB = (await call('items.get', { id: b.id })).item;
    await call('items.save', { item: { ...gotB, title: 'Other 2' } });
    expect((await call('items.history', { id: a.id })).versions).toHaveLength(2);
    expect(await call('items.clearHistory', { id: a.id })).toEqual({ ok: true, removed: 2 });
    expect((await call('items.history', { id: a.id })).versions).toHaveLength(0);
    expect((await call('items.get', { id: a.id })).item.title).toBe('v3'); // current version untouched
    expect((await call('items.history', { id: b.id })).versions).toHaveLength(1); // other items keep theirs
    expect(await call('items.clearHistory', { id: a.id })).toEqual({ ok: true, removed: 0 });
    expect(await call('items.clearHistory', { id: '' })).toEqual({ ok: false, removed: 0 });
    // the dropped snapshots are gone from storage too, not just hidden
    expect((await store.getItem(a.id))?.history ?? []).toHaveLength(0);
    await call('vault.lock', {});
    expect((await call('items.clearHistory', { id: a.id })).locked).toBe(true);
  });

  it('share.create: no-server, then posts envelope and keeps key in fragment', async () => {
    const { call } = ctx;
    await call('vault.create', { masterPassword: 'm' });
    const saved = await call('items.save', { item: item() });
    expect(await call('share.create', { itemId: saved.id })).toEqual({ ok: false, error: 'no-server' });
    await (globalThis as any).chrome.storage.local.set({ 'pv:sync': { serverUrl: 'http://srv.test/', accountId: 'a', token: 't' } });
    let sent = '';
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: { body: string }) => {
      sent = `${url}|${init.body}`;
      return new Response(JSON.stringify({ token: 'TOK' }), { status: 201 });
    }) as unknown as typeof fetch;
    try {
      const r = await call('share.create', { itemId: saved.id, expiresInSec: 60 });
      expect(r.ok).toBe(true);
      expect(r.url).toMatch(/^http:\/\/srv\.test\/share\/TOK#[A-Za-z0-9_-]{43}$/);
      const key = r.url.split('#')[1];
      expect(sent.startsWith('http://srv.test/v1/shares|')).toBe(true);
      expect(sent).not.toContain(key);
      expect(sent).not.toContain('p@ss-w0rd');
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('password change + attachments via dispatch', () => {
  it('vault.changePassword', async () => {
    const { call } = await setup();
    await call('vault.create', { masterPassword: 'm1' });
    expect(await call('vault.changePassword', { oldPassword: 'bad', newPassword: 'm2' })).toEqual({
      ok: false,
      error: 'wrong-password',
    });
    expect((await call('vault.changePassword', { oldPassword: 'm1', newPassword: 'm2' })).ok).toBe(true);
    await call('vault.lock', {});
    expect((await call('vault.unlock', { masterPassword: 'm1' })).ok).toBe(false);
    expect((await call('vault.unlock', { masterPassword: 'm2' })).ok).toBe(true);
    await call('vault.lock', {});
    expect((await call('vault.changePassword', { oldPassword: 'm2', newPassword: 'm3' })).ok).toBe(false);
  });

  it('attach.* round-trip, items.save keeps attachments, size limits', async () => {
    const { call } = await setup();
    await call('vault.create', { masterPassword: 'm' });
    const saved = await call('items.save', { item: item() });
    const dataB64 = Buffer.from('secret file').toString('base64');
    const added = await call('attach.add', { itemId: saved.id, name: 'f.txt', mime: 'text/plain', dataB64 });
    expect(added.ok).toBe(true);
    expect((await call('attach.list', { itemId: saved.id })).attachments[0]).toMatchObject({ name: 'f.txt', size: 11 });
    // UI re-saves the item without attachments: they must survive
    const got = (await call('items.get', { id: saved.id })).item;
    const { attachments: _a, ...plain } = got;
    await call('items.save', { item: { ...plain, title: 'Renamed' } });
    expect((await call('attach.get', { itemId: saved.id, attachmentId: added.attachmentId })).dataB64).toBe(dataB64);
    const big = Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64');
    expect(await call('attach.add', { itemId: saved.id, name: 'big', mime: 'x/y', dataB64: big })).toEqual({
      ok: false,
      error: 'too-large',
    });
    const four = Buffer.alloc(4 * 1024 * 1024).toString('base64');
    for (let i = 0; i < 4; i++) {
      expect((await call('attach.add', { itemId: saved.id, name: `c${i}`, mime: 'x/y', dataB64: four })).ok).toBe(true);
    }
    expect((await call('attach.add', { itemId: saved.id, name: 'over', mime: 'x/y', dataB64: four })).error).toBe('too-large');
    expect((await call('attach.remove', { itemId: saved.id, attachmentId: added.attachmentId })).ok).toBe(true);
    expect((await call('attach.get', { itemId: saved.id, attachmentId: added.attachmentId })).dataB64).toBeNull();
    await call('vault.lock', {});
    expect((await call('attach.add', { itemId: saved.id, name: 'f', mime: 'x/y', dataB64 })).error).toBe('locked');
  });
});

/** sync switched on and working, without a vault server behind it */
const syncs = { now: async () => ({ ok: true }), schedule: () => {} } as unknown as SyncService;

describe('account-to-account sharing handlers', () => {
  function fakeServer() {
    const pub = new Map<string, string>();
    const inbox = new Map<string, Array<{ id: string; from: string; envelope: string }>>();
    let n = 0;
    const fetchFn = (async (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
      const u = new URL(url);
      const m = init?.method ?? 'GET';
      const parts = u.pathname.split('/'); // '', v1, accounts, id, kind, [shareId]
      const id = parts[3] as string;
      if (parts[4] === 'pubkey') {
        if (m === 'POST') {
          expect(init?.headers?.Authorization).toBe('Bearer tok-' + id);
          pub.set(id, JSON.parse(init?.body as string).publicKey);
          return new Response(JSON.stringify({ ok: true }));
        }
        const k = pub.get(id);
        return k ? new Response(JSON.stringify({ publicKey: k })) : new Response('{}', { status: 404 });
      }
      if (parts[4] === 'inbox') {
        if (m === 'POST') {
          const b = JSON.parse(init?.body as string);
          const sid = 's' + ++n;
          inbox.set(id, [...(inbox.get(id) ?? []), { id: sid, from: b.from, envelope: b.envelope }]);
          return new Response(JSON.stringify({ id: sid }), { status: 201 });
        }
        expect(init?.headers?.Authorization).toBe('Bearer tok-' + id);
        if (m === 'DELETE') {
          inbox.set(id, (inbox.get(id) ?? []).filter((r) => r.id !== parts[5]));
          return new Response(JSON.stringify({ ok: true }));
        }
        return new Response(JSON.stringify({ shares: inbox.get(id) ?? [] }));
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    return { fetchFn, pub, inbox };
  }

  async function party(id: string, fetchFn: typeof fetch, extra: Record<string, unknown> = { sync: syncs }) {
    const store = new PassVaultStore(new MemStorage(), { newKdf: fastKdf });
    await store.init();
    const handlers = createHandlers({ store, fetchFn, ...extra });
    const call = async <M extends RpcMethod>(method: M, payload: RpcReq<M>): Promise<any> => {
      await (globalThis as any).chrome.storage.local.set({
        'pv:sync': { serverUrl: 'http://srv.test/', accountId: id, token: 'tok-' + id },
      });
      return dispatch(handlers, { __passvault: true, method, payload }, { kind: 'extension' });
    };
    await call('vault.create', { masterPassword: 'm-' + id });
    await call('settings.set', { patch: { sync: { enabled: true, pollSeconds: 60 } } });
    return { store, handlers, call };
  }

  beforeEach(() => installFakeChrome());

  it('ensureKeypair posts the public key; no-server without creds', async () => {
    const srv = fakeServer();
    const a = await party('A', srv.fetchFn);
    const r = await a.call('account.ensureKeypair', {});
    expect(r.ok).toBe(true);
    expect(srv.pub.get('A')).toBe(r.publicKey);
    await (globalThis as any).chrome.storage.local.remove('pv:sync');
    expect(
      await dispatch(a.handlers, { __passvault: true, method: 'account.ensureKeypair', payload: {} }, { kind: 'extension' }),
    ).toEqual({ ok: false, error: 'no-server' });
  });

  it('a new key is stored on the server before it is published', async () => {
    const srv = fakeServer();
    const order: string[] = [];
    let uploaded = '';
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/pubkey')) { order.push('publish'); return srv.fetchFn(url, init); }
      if (init?.method === 'PUT') { order.push('upload'); uploaded = String(init.body); return new Response('{"version":1}'); }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fetchFn);
    const a = await party('A', fetchFn, {});
    const r = await a.call('account.ensureKeypair', { ifChanged: true });
    vi.unstubAllGlobals();
    expect(r.ok).toBe(true);
    expect(order[0]).toBe('upload');
    expect(order.at(-1)).toBe('publish');
    expect(uploaded).toContain(r.publicKey);
  });

  it('no key is published while sync is off or failing: the account may already have another one', async () => {
    const srv = fakeServer();
    srv.pub.set('A', 'the key of another device');
    let works = false;
    const a = await party('A', srv.fetchFn, { sync: { ...syncs, now: async () => ({ ok: works }) } });
    for (const payload of [{}, { ifChanged: true }]) expect((await a.call('account.ensureKeypair', payload)).error).toBe('network');
    works = true;
    await a.call('settings.set', { patch: { sync: { enabled: false, pollSeconds: 60 } } });
    expect((await a.call('account.ensureKeypair', {})).error).toBe('sync-off');
    expect([srv.pub.get('A'), await a.store.getAccountPublicKey()]).toEqual(['the key of another device', null]);
  });

  it('share to account -> inbox -> accept adds the item and deletes the record', async () => {
    const srv = fakeServer();
    const a = await party('A', srv.fetchFn);
    const b = await party('B', srv.fetchFn);
    expect((await a.call('share.toAccount', { itemId: 'x', toAccountId: 'B' })).error).toBe('not-found');
    const saved = await a.call('items.save', { item: item() });
    expect((await a.call('share.toAccount', { itemId: saved.id, toAccountId: 'B' })).error).toBe('no-recipient');
    await b.call('account.ensureKeypair', {});
    expect(await a.call('share.toAccount', { itemId: saved.id, toAccountId: 'B' })).toEqual({ ok: true });
    const rec = srv.inbox.get('B')?.[0];
    expect(rec?.from).toBe('A');
    expect(JSON.stringify(rec)).not.toContain('p@ss-w0rd');

    const inbox = await b.call('shares.inbox', {});
    expect(inbox.shares).toEqual([{ id: rec?.id, from: 'A', title: 'Example' }]);
    expect((await b.call('shares.accept', { id: 'nope' })).error).toBe('not-found');
    expect((await b.call('shares.accept', { id: rec?.id as string })).ok).toBe(true);
    expect(srv.inbox.get('B')).toEqual([]);
    const items = (await b.call('items.list', {})).items;
    expect(items.length).toBe(1);
    const got = (await b.call('items.get', { id: items[0].id })).item;
    expect(got.title).toBe('Example');
    expect(got.sections[0].fields[0].value).toBe('p@ss-w0rd');
    expect(got.id).not.toBe(saved.id);
    expect((await b.call('shares.accept', { id: rec?.id as string })).error).toBe('not-found');
  });

  it('dismiss deletes the record without adding an item; undecryptable records are skipped', async () => {
    const srv = fakeServer();
    const a = await party('A', srv.fetchFn);
    const b = await party('B', srv.fetchFn);
    await b.call('account.ensureKeypair', {});
    const saved = await a.call('items.save', { item: item() });
    await a.call('share.toAccount', { itemId: saved.id, toAccountId: 'B' });
    srv.inbox.get('B')?.push({ id: 'junk', from: 'Z', envelope: 'not-an-envelope' });
    const inbox = await b.call('shares.inbox', {});
    expect(inbox.shares.length).toBe(1);
    expect(inbox.unreadable).toEqual(['junk']);
    const id = inbox.shares[0].id;
    expect(await b.call('shares.dismiss', { id })).toEqual({ ok: true });
    expect(srv.inbox.get('B')?.some((r) => r.id === id)).toBe(false);
    expect((await b.call('items.list', {})).items.length).toBe(0);
    expect((await b.call('shares.accept', { id })).error).toBe('not-found');
  });

  it('locked vault is reported', async () => {
    const srv = fakeServer();
    const a = await party('A', srv.fetchFn);
    await a.call('vault.lock', {});
    expect((await a.call('account.ensureKeypair', {})).error).toBe('locked');
    expect((await a.call('share.toAccount', { itemId: 'x', toAccountId: 'B' })).error).toBe('locked');
    expect((await a.call('shares.inbox', {})).shares).toEqual([]);
    expect((await a.call('shares.accept', { id: 'x' })).error).toBe('locked');
  });
});

describe('wave-10 hardening (M1, H-A3, M4, M5, L3, L4)', () => {
  const okThrottle = () => {
    const calls = { fail: 0, reset: 0 };
    return {
      calls,
      throttle: {
        check: async () => null,
        recordFailure: async () => void calls.fail++,
        failures: async () => calls.fail,
        reset: async () => void calls.reset++,
      },
    };
  };

  function server() {
    const pub = new Map<string, string>();
    const inbox = new Map<string, Array<{ id: string; from: string; envelope: string }>>();
    let n = 0;
    const fetchFn = (async (url: string, init?: { method?: string; body?: string }) => {
      const parts = new URL(url).pathname.split('/');
      const id = parts[3] as string;
      const m = init?.method ?? 'GET';
      if (parts[4] === 'pubkey') {
        if (m === 'POST') {
          pub.set(id, JSON.parse(init?.body as string).publicKey);
          return new Response('{}');
        }
        const k = pub.get(id);
        return k ? new Response(JSON.stringify({ publicKey: k })) : new Response('{}', { status: 404 });
      }
      if (m === 'POST') {
        const b = JSON.parse(init?.body as string);
        inbox.set(id, [...(inbox.get(id) ?? []), { id: 's' + ++n, from: b.from, envelope: b.envelope }]);
        return new Response('{}', { status: 201 });
      }
      if (m === 'DELETE') {
        inbox.set(id, (inbox.get(id) ?? []).filter((r) => r.id !== parts[5]));
        return new Response('{}');
      }
      return new Response(JSON.stringify({ shares: inbox.get(id) ?? [] }));
    }) as unknown as typeof fetch;
    return { fetchFn, pub, inbox };
  }

  async function party(id: string, fetchFn: typeof fetch, extra: Record<string, unknown> = {}) {
    const store = new PassVaultStore(new MemStorage(), { newKdf: fastKdf });
    await store.init();
    const t = okThrottle();
    const handlers = createHandlers({ store, fetchFn, throttle: t.throttle, sync: syncs, ...extra });
    const call = async <M extends RpcMethod>(method: M, payload: RpcReq<M>): Promise<any> => {
      await (globalThis as any).chrome.storage.local.set({
        'pv:sync': { serverUrl: 'http://srv.test/', accountId: id, token: 'tok-' + id },
      });
      return dispatch(handlers, { __passvault: true, method, payload }, { kind: 'extension' });
    };
    await call('vault.create', { masterPassword: 'm-' + id });
    await call('settings.set', { patch: { sync: { enabled: true, pollSeconds: 60 } } });
    return { store, call, t };
  }

  beforeEach(() => installFakeChrome());

  it('M1: pending shares are cleared by a lock (accept after relock is not-found)', async () => {
    const srv = server();
    const a = await party('A', srv.fetchFn);
    const b = await party('B', srv.fetchFn);
    await b.call('account.ensureKeypair', {});
    const saved = await a.call('items.save', { item: item() });
    await a.call('share.toAccount', { itemId: saved.id, toAccountId: 'B' });
    const inbox = await b.call('shares.inbox', {});
    expect(inbox.shares).toHaveLength(1);
    expect(inbox.shares[0].from).toBe('A');
    b.store.lock(); // autolock path: no handler call
    expect((await b.call('shares.accept', { id: inbox.shares[0].id })).error).toBe('locked');
    expect((await b.call('vault.unlock', { masterPassword: 'm-B' })).ok).toBe(true);
    expect((await b.call('shares.accept', { id: inbox.shares[0].id })).error).toBe('not-found');
    expect((await b.call('shares.inbox', {})).shares).toHaveLength(1); // refresh works
  });

  it('H-A3: rejects a payload whose meta.to is not me; dedupes a repeated shareId', async () => {
    const srv = server();
    const a = await party('A', srv.fetchFn);
    const b = await party('B', srv.fetchFn);
    await b.call('account.ensureKeypair', {});
    srv.pub.set('X', srv.pub.get('B') as string); // sealed to the B key but addressed to X
    const saved = await a.call('items.save', { item: item() });
    await a.call('share.toAccount', { itemId: saved.id, toAccountId: 'X' });
    const misaddressed = srv.inbox.get('X') ?? [];
    srv.inbox.set('B', misaddressed.map((r) => ({ ...r, id: 'mis' })));
    expect(await b.call('shares.inbox', {})).toEqual({ shares: [], unreadable: ['mis'] });
    expect((await b.call('shares.accept', { id: 'mis' })).error).toBe('not-found');

    srv.inbox.set('B', []);
    await a.call('share.toAccount', { itemId: saved.id, toAccountId: 'B' });
    const rec = srv.inbox.get('B')?.[0] as { id: string; from: string; envelope: string };
    srv.inbox.get('B')?.push({ ...rec, id: 'dup' });
    const list = (await b.call('shares.inbox', {})).shares;
    expect(list.map((s: { id: string }) => s.id)).toEqual([rec.id]);
    expect((await b.call('shares.accept', { id: rec.id })).ok).toBe(true);
    srv.inbox.set('B', [{ ...rec, id: 'replay' }]);
    expect((await b.call('shares.inbox', {})).shares).toEqual([]);
  });

  it('M4: wrong old password records a throttle failure; success resets', async () => {
    const srv = server();
    const a = await party('A', srv.fetchFn);
    expect((await a.call('vault.changePassword', { oldPassword: 'bad', newPassword: 'n' })).error).toBe('wrong-password');
    expect(a.t.calls.fail).toBe(1);
    expect((await a.call('vault.changePassword', { oldPassword: 'm-A', newPassword: 'n' })).ok).toBe(true);
    expect(a.t.calls.reset).toBeGreaterThan(0);
  });

  it('M4: a blocked throttle refuses changePassword without touching the store', async () => {
    const srv = server();
    const blocked = { check: async () => 'throttled:30', recordFailure: async () => {}, reset: async () => {} };
    const a = await party('A', srv.fetchFn, { throttle: blocked });
    expect(await a.call('vault.changePassword', { oldPassword: 'm-A', newPassword: 'n' })).toEqual({
      ok: false,
      error: 'throttled:30',
    });
  });

  it('L3: clipboard.copied with seconds "x"/negative falls back to the setting', async () => {
    const scheduled: number[] = [];
    const clip = { schedule: (s: number) => void scheduled.push(s), cancel() {}, flush() {}, flushPending() {} };
    const a = await party('A', server().fetchFn, { clipboard: clip });
    await a.call('clipboard.copied', { seconds: 'x' as unknown as number });
    await a.call('clipboard.copied', { seconds: -5 });
    await a.call('clipboard.copied', { seconds: NaN });
    await a.call('clipboard.copied', { seconds: 10 });
    const d = DEFAULT_SETTINGS.clipboardClearSeconds;
    expect(scheduled).toEqual([d, d, d, 10]);
    expect(d).toBeGreaterThan(0);
  });

  it('L4: attach.add rejects non-base64 and oversized name/mime', async () => {
    const a = await party('A', server().fetchFn);
    const saved = await a.call('items.save', { item: item() });
    const add = (o: Partial<{ name: string; mime: string; dataB64: string }>) =>
      a.call('attach.add', { itemId: saved.id, name: 'f', mime: 'x/y', dataB64: 'QUJD', ...o });
    expect((await add({})).ok).toBe(true);
    expect((await add({ dataB64: 'not base64!!' })).error).toBe('invalid');
    expect((await add({ dataB64: 'QUJ' })).error).toBe('invalid');
    expect((await add({ name: 'n'.repeat(256) })).error).toBe('invalid');
    expect((await add({ mime: 'm'.repeat(256) })).error).toBe('invalid');
  });

  it('M5: a second consent prompt for the same origin is refused while one is open; per-minute cap', async () => {
    const { requestConsent, resetConsentRateLimit, handleConsentMessage } = await import('./consent');
    resetConsentRateLimit();
    const env = { openWindow: async () => 1, closeWindow: () => {}, timeoutMs: 60_000 };
    const mk = (id: string) => ({ id, kind: 'get' as const, rpId: 'e.com', origin: 'https://spam.test' });
    const first = requestConsent(mk('c1'), env);
    const second = await requestConsent(mk('c2'), env);
    expect(second.approved).toBe(false);
    handleConsentMessage({ __pvConsent: 'result', result: { id: 'c1', approved: true } });
    expect((await first).approved).toBe(true);
    for (let i = 3; i <= 6; i++) {
      const p = requestConsent(mk('c' + i), env);
      handleConsentMessage({ __pvConsent: 'result', result: { id: 'c' + i, approved: true } });
      expect((await p).approved).toBe(true);
    }
    expect((await requestConsent(mk('c9'), env)).approved).toBe(false);
    resetConsentRateLimit();
  });
});

describe('quickunlock storage handlers', () => {
  it('save -> status -> get -> disable round-trip', async () => {
    const { call } = await setup();
    expect(await call('quickunlock.status', {})).toEqual({ enabled: false });
    expect(await call('quickunlock.get', {})).toEqual({ credentialId: null, prfSalt: null, sealed: null });
    const rec = { credentialId: 'cred', prfSalt: 'salt', sealed: { iv: 'iv', ct: 'ct' } };
    expect(await call('quickunlock.save', rec)).toEqual({ ok: true });
    expect(await call('quickunlock.status', {})).toEqual({ enabled: true });
    expect(await call('quickunlock.get', {})).toEqual(rec);
    expect(await call('quickunlock.disable', {})).toEqual({ ok: true });
    expect(await call('quickunlock.status', {})).toEqual({ enabled: false });
    expect(await call('quickunlock.get', {})).toEqual({ credentialId: null, prfSalt: null, sealed: null });
  });

  it('stores under pv:quick and rejects content senders', async () => {
    const { call, callAs } = await setup();
    await call('quickunlock.save', { credentialId: 'c', prfSalt: 's', sealed: { iv: 'i', ct: 't' } });
    const got = await (globalThis as any).chrome.storage.local.get('pv:quick');
    expect(got['pv:quick']).toEqual({ credentialId: 'c', prfSalt: 's', sealed: { iv: 'i', ct: 't' } });
    const fromContent = callAs({ kind: 'content', origin: 'https://example.com' } as SenderContext);
    const r = await fromContent('quickunlock.status', {}).catch((e: unknown) => e);
    expect(isRpcError(r) || r instanceof Error).toBe(true);
  });
});

describe('watchtower.run', () => {
  const login = (title: string, pw: string, href: string, extra: Partial<VaultItem> = {}): VaultItem => ({
    ...item(),
    title,
    uris: [{ href, match: 'domain' }],
    sections: [{ id: 's', fields: [{ id: 'pw', label: 'Password', kind: 'password', value: pw }] }],
    ...extra,
  });

  it('returns a report with issues and score < 100 (offline)', async () => {
    const { call } = await setup();
    await call('vault.create', { masterPassword: 'm' });
    await call('items.save', { item: login('weak', '123', 'https://a.example') });
    await call('items.save', { item: login('r1', 'Zq9!vLk#42xTmW', 'https://b.example') });
    await call('items.save', { item: login('r2', 'Zq9!vLk#42xTmW', 'https://c.example') });
    await call('items.save', { item: login('http', 'Gh7$pRt@91bNcQ', 'http://d.example') });
    const r = await call('watchtower.run', {});
    const report = r.report;
    expect(report.weak.length).toBeGreaterThan(0);
    expect(report.reused.length).toBeGreaterThan(0);
    expect(report.unsecured.length).toBeGreaterThan(0);
    expect(report.missing2fa.length).toBeGreaterThan(0);
    expect(report.breached).toHaveLength(0);
    expect(report.score).toBeLessThan(100);
    expect(JSON.stringify(report)).not.toContain('Zq9!vLk#42xTmW');
  });

  it('locked vault returns typed error', async () => {
    const { call } = await setup();
    await call('vault.create', { masterPassword: 'm' });
    await call('vault.lock', {});
    const r = await call('watchtower.run', {});
    expect(isRpcError(r)).toBe(true);
    expect(r.locked).toBe(true);
  });
});

describe('watchtower.merge', () => {
  const login = (title: string, user: string, pw: string, href: string): VaultItem => ({
    ...item(), id: '', title, uris: [{ href, match: 'domain' }],
    sections: [{ id: 's', fields: [
      { id: 'username', label: 'Username', kind: 'text', value: user },
      { id: 'password', label: 'Password', kind: 'password', value: pw },
    ] }],
  });

  it('merges a detected group into the newest item and trashes the rest', async () => {
    const { call } = await setup();
    await call('vault.create', { masterPassword: 'm' });
    const a = await call('items.save', { item: { ...login('Old', 'me', 'old-Pw#1', 'https://www.ex.com'), notes: 'old note' } });
    await new Promise((r) => setTimeout(r, 5));
    const b = await call('items.save', { item: login('New', 'ME', 'new-Pw#2', 'https://login.ex.com') });
    const report = (await call('watchtower.run', {})).report;
    expect(report.duplicates).toHaveLength(1);
    expect(report.duplicates[0]!.itemIds).toEqual([b.id, a.id]);

    const r = await call('watchtower.merge', { ids: [a.id, b.id] });
    expect(r).toEqual({ ok: true, id: b.id });
    const merged = (await call('items.get', { id: b.id })).item!;
    expect(merged.uris.map((u: { href: string }) => u.href)).toEqual(['https://login.ex.com', 'https://www.ex.com']);
    expect(merged.notes).toBe('old note');
    expect(JSON.stringify(merged.sections)).toContain('old-Pw#1');
    expect((await call('items.get', { id: a.id })).item!.trashed).toBe(true);
    expect((await call('watchtower.run', {})).report.duplicates).toHaveLength(0);
  });

  it('refuses items that are not one duplicate group, and content senders', async () => {
    const { call, callAs } = await setup();
    await call('vault.create', { masterPassword: 'm' });
    const a = await call('items.save', { item: login('A', 'me', 'x', 'https://a.com') });
    const b = await call('items.save', { item: login('B', 'me', 'x', 'https://b.com') });
    expect(await call('watchtower.merge', { ids: [a.id, b.id] })).toEqual({ ok: false, error: 'not-duplicates' });
    expect(await call('watchtower.merge', { ids: [a.id] })).toEqual({ ok: false, error: 'invalid' });
    expect((await call('items.get', { id: b.id })).item!.trashed).toBe(false);
    const fromContent = callAs({ kind: 'content', origin: 'https://a.com' } as SenderContext);
    const r = await fromContent('watchtower.merge', { ids: [a.id, b.id] }).catch((e: unknown) => e);
    expect(isRpcError(r) || r instanceof Error).toBe(true);
  });
});

describe('passkeys.list', () => {
  const pk = (rpId: string, userName: string, createdAt: number): VaultItem => ({
    ...item(), type: 'passkey', title: `${rpId} — ${userName}`, sections: [],
    passkey: { credentialId: 'cred', rpId, userHandle: 'uh', userName, privateKey: 'SECRET-PKCS8', publicKey: 'pub', signCount: 0, createdAt },
  });

  it('lists live passkeys sorted by rp/user, without private keys, and soft-delete hides them', async () => {
    const { call, callAs } = await setup();
    await call('vault.create', { masterPassword: 'm' });
    const b = await call('items.save', { item: pk('b.com', 'zed', 2) });
    const a = await call('items.save', { item: pk('a.com', 'me', 1) });
    await call('items.save', { item: item() });
    const r = await call('passkeys.list', {});
    expect(r.passkeys).toEqual([
      { id: a.id, title: 'a.com — me', rpId: 'a.com', userName: 'me', createdAt: 1 },
      { id: b.id, title: 'b.com — zed', rpId: 'b.com', userName: 'zed', createdAt: 2 },
    ]);
    expect(JSON.stringify(r)).not.toContain('SECRET-PKCS8');

    await call('items.delete', { id: a.id });
    expect((await call('passkeys.list', {})).passkeys.map((p: { id: string }) => p.id)).toEqual([b.id]);
    // soft delete: the record is still there (trash), restorable
    expect((await call('items.get', { id: a.id })).item!.passkey.privateKey).toBe('SECRET-PKCS8');

    const fromContent = callAs({ kind: 'content', origin: 'https://a.com' } as SenderContext);
    const denied = await fromContent('passkeys.list', {}).catch((e: unknown) => e);
    expect(isRpcError(denied) || denied instanceof Error).toBe(true);
  });
});

describe('trash', () => {
  it('lists only trashed items (incl. passkeys) as metadata, restores them, purges only trashed ones', async () => {
    const { call, callAs } = await setup();
    await call('vault.create', { masterPassword: 'm' });
    const live = await call('items.save', { item: item() });
    const gone = await call('items.save', { item: item() });
    const pk = await call('items.save', { item: { ...item(), type: 'passkey', title: 'a.com — me', sections: [],
      passkey: { credentialId: 'cred', rpId: 'a.com', userHandle: 'uh', userName: 'me', privateKey: 'SECRET-PKCS8', publicKey: 'pub', signCount: 0, createdAt: 1 } } });
    await call('items.delete', { id: gone.id });
    await call('items.delete', { id: pk.id });

    const listed = await call('trash.list', {});
    expect(listed.items.map((m: { id: string }) => m.id).sort()).toEqual([gone.id, pk.id].sort());
    expect(JSON.stringify(listed)).not.toContain('SECRET-PKCS8');
    expect(JSON.stringify(listed)).not.toContain('"sections"');

    // purge refuses a live item: it stays intact
    expect((await call('trash.purge', { id: live.id })).ok).toBe(false);
    expect((await call('items.get', { id: live.id })).item).not.toBeNull();
    expect((await call('trash.restore', { id: live.id })).ok).toBe(false);
    expect((await call('trash.purge', { id: 'nope' })).ok).toBe(false);

    // restore brings the passkey back to the live lists
    expect((await call('trash.restore', { id: pk.id })).ok).toBe(true);
    expect((await call('items.get', { id: pk.id })).item!.trashed).toBe(false);
    expect((await call('passkeys.list', {})).passkeys.map((p: { id: string }) => p.id)).toEqual([pk.id]);

    // purge erases the trashed item for good
    expect((await call('trash.purge', { id: gone.id })).ok).toBe(true);
    expect((await call('items.get', { id: gone.id })).item).toBeNull();
    expect((await call('trash.list', {})).items).toEqual([]);

    // empty trash: erases every trashed item and passkey, leaves live items alone
    const t1 = await call('items.save', { item: item() });
    await call('items.delete', { id: t1.id });
    await call('items.delete', { id: pk.id });
    expect(await call('trash.empty', {})).toEqual({ purged: 2 });
    expect((await call('items.get', { id: t1.id })).item).toBeNull();
    expect((await call('items.get', { id: pk.id })).item).toBeNull();
    expect((await call('items.get', { id: live.id })).item!.trashed).toBe(false);
    expect(await call('trash.empty', {})).toEqual({ purged: 0 });

    const fromContent = callAs({ kind: 'content', origin: 'https://a.com' } as SenderContext);
    for (const m of ['trash.list', 'trash.restore', 'trash.purge', 'trash.empty'] as const) {
      const denied = await fromContent(m, { id: live.id }).catch((e: unknown) => e);
      expect(isRpcError(denied) || denied instanceof Error).toBe(true);
    }
    expect((await call('items.get', { id: live.id })).item).not.toBeNull();
  });
});

describe('M3: passkey consent re-verifies the master password', () => {
  const ORIGIN = 'https://example.com';
  const sender: SenderContext = { kind: 'content', origin: ORIGIN } as SenderContext;
  const b64urlToBytes = (s: string) => Uint8Array.from(Buffer.from(s, 'base64url'));
  const flags = (authDataB64: string) => b64urlToBytes(authDataB64)[32] ?? 0;
  const UV = 0x04;

  async function setupWith(consents: Array<{ approved: boolean; password?: string }>) {
    installFakeChrome();
    const store = new PassVaultStore(new MemStorage(), { newKdf: fastKdf });
    await store.init();
    await store.create('master-1');
    const checked: string[] = [];
    const fake = new Proxy(store, {
      get(t, p) {
        if (p === 'verifyPassword') {
          return async (pw: string) => {
            checked.push(pw);
            return pw === 'master-1';
          };
        }
        const v = Reflect.get(t, p, t);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    const seen: unknown[] = [];
    const handlers = createHandlers({
      store: fake,
      requestConsent: async (req) => {
        seen.push(req);
        const c = consents.shift() ?? { approved: false };
        return { id: req.id, approved: c.approved, verified: true, ...(c.password !== undefined ? { password: c.password } : {}) };
      },
    });
    const call = <M extends RpcMethod>(method: M, payload: RpcReq<M>) =>
      dispatch(handlers, { __passvault: true, method, payload }, sender) as Promise<any>;
    return { call, checked, seen, store };
  }

  const createOpts = (uv?: string) => ({
    rp: { id: 'example.com', name: 'Example' },
    user: { id: 'dXNlcg', name: 'bob', displayName: 'Bob' },
    challenge: 'AAAA',
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    ...(uv ? { authenticatorSelection: { userVerification: uv } } : {}),
  });

  it('correct password sets the UV flag on create and get', async () => {
    const { call, checked } = await setupWith([
      { approved: true, password: 'master-1' },
      { approved: true, password: 'master-1' },
    ]);
    const made = await call('passkey.create', { origin: ORIGIN, options: createOpts('required') });
    expect(made.ok).toBe(true);
    expect(flags(made.credential.response.authenticatorData) & UV).toBe(UV);
    const got = await call('passkey.get', {
      origin: ORIGIN,
      options: { challenge: 'AAAA', rpId: 'example.com', userVerification: 'required' },
    });
    expect(got.ok).toBe(true);
    expect(flags(got.assertion.response.authenticatorData) & UV).toBe(UV);
    expect(checked).toEqual(['master-1', 'master-1']);
  });

  it('locked vault: one consent window unlocks with the password and approves (UV set); wrong password stays locked', async () => {
    const { call, seen, store } = await setupWith([
      { approved: true, password: 'wrong' },
      { approved: true, password: 'master-1' },
    ]);
    store.lock();
    expect(await call('passkey.create', { origin: ORIGIN, options: createOpts('required') })).toEqual({ ok: false, error: 'declined' });
    expect(store.state().state).toBe('locked');
    const made = await call('passkey.create', { origin: ORIGIN, options: createOpts('required') });
    expect(made.ok).toBe(true);
    expect(flags(made.credential.response.authenticatorData) & UV).toBe(UV);
    expect(seen).toHaveLength(2); // no second prompt after unlocking
    expect((seen[1] as { locked?: boolean }).locked).toBe(true);
    store.lock();
    // autofill-style requests never pop a window while locked
    expect(await call('passkey.get', { origin: ORIGIN, options: { challenge: 'AAAA', rpId: 'example.com', mediation: 'conditional' } })).toEqual({ ok: false, error: 'declined' });
    expect(seen).toHaveLength(2);
  });

  it("UV 'required' with wrong or absent password is declined (nothing saved)", async () => {
    const { call } = await setupWith([
      { approved: true, password: 'nope' },
      { approved: true },
      { approved: true, password: '' },
    ]);
    expect(await call('passkey.create', { origin: ORIGIN, options: createOpts('required') })).toEqual({
      ok: false,
      error: 'declined',
    });
    expect(await call('passkey.create', { origin: ORIGIN, options: createOpts('required') })).toEqual({
      ok: false,
      error: 'declined',
    });
    expect(await call('passkey.create', { origin: ORIGIN, options: createOpts('required') })).toEqual({
      ok: false,
      error: 'declined',
    });
    expect((await call('items.list', {})).items ?? []).toHaveLength(0);
  });

  it("UV 'preferred' with wrong password proceeds with uv false; correct password gives uv true", async () => {
    const { call } = await setupWith([
      { approved: true, password: 'nope' },
      { approved: true },
      { approved: true, password: 'master-1' },
    ]);
    const a = await call('passkey.create', { origin: ORIGIN, options: createOpts('preferred') });
    expect(a.ok).toBe(true);
    expect(flags(a.credential.response.authenticatorData) & UV).toBe(0);
    const getOpts = { challenge: 'AAAA', rpId: 'example.com', userVerification: 'preferred' };
    const g1 = await call('passkey.get', { origin: ORIGIN, options: getOpts });
    expect(g1.ok).toBe(true);
    expect(flags(g1.assertion.response.authenticatorData) & UV).toBe(0);
    const g2 = await call('passkey.get', { origin: ORIGIN, options: getOpts });
    expect(g2.ok).toBe(true);
    expect(flags(g2.assertion.response.authenticatorData) & UV).toBe(UV);
  });

  it('unapproved consent never verifies a password', async () => {
    const { call, checked } = await setupWith([{ approved: false, password: 'master-1' }]);
    expect((await call('passkey.create', { origin: ORIGIN, options: createOpts('preferred') })).error).toBe('declined');
    expect(checked).toEqual([]);
  });
});

describe('M3: consent message forwards the password only on approval', () => {
  it('handleConsentMessage keeps password for approvals, drops it for denials', async () => {
    const { requestConsent, resetConsentRateLimit, handleConsentMessage } = await import('./consent');
    resetConsentRateLimit();
    const env = { openWindow: async () => 1, closeWindow: () => {}, timeoutMs: 60_000 };
    const mk = (id: string, origin: string) => ({ id, kind: 'get' as const, rpId: 'e.com', origin });
    const a = requestConsent(mk('pw1', 'https://pw-a.test'), env);
    handleConsentMessage({ __pvConsent: 'result', result: { id: 'pw1', approved: true, password: 'secret' } });
    expect((await a).password).toBe('secret');
    const b = requestConsent(mk('pw2', 'https://pw-b.test'), env);
    handleConsentMessage({ __pvConsent: 'result', result: { id: 'pw2', approved: false, password: 'secret' } });
    expect((await b).password).toBeUndefined();
    const c = requestConsent(mk('pw3', 'https://pw-c.test'), env);
    handleConsentMessage({ __pvConsent: 'result', result: { id: 'pw3', approved: true, password: 42 } });
    expect((await c).password).toBeUndefined();
    resetConsentRateLimit();
  });
});

describe('card / identity autofill RPCs', () => {
  it('serves card values to https content only; refuses http and login items', async () => {
    const { call, callAs } = await setup();
    await call('vault.create', { masterPassword: 'm' });
    const card: VaultItem = {
      ...item(), type: 'creditCard', title: 'Visa', uris: [],
      sections: [{ id: 'main', fields: [
        { id: 'number', label: 'Card number', kind: 'number', value: '4111111111111111' },
        { id: 'expiry', label: 'Expiry', kind: 'monthYear', value: '03/2028' },
      ] }],
    };
    const cardId = (await call('items.save', { item: card })).id;
    const loginId = (await call('items.save', { item: item() })).id;
    const https = callAs({ kind: 'content', origin: 'https://shop.example' } as SenderContext);
    const http = callAs({ kind: 'content', origin: 'http://shop.example' } as SenderContext);

    expect((await https('fill.profiles', {})).items.map((i: { id: string }) => i.id)).toEqual([cardId]);
    expect((await https('fill.profile', { id: cardId })).values).toMatchObject({ ccNumber: '4111111111111111', ccExpMonth: '03' });
    expect(isRpcError(await https('fill.profile', { id: loginId }))).toBe(true);
    expect(isRpcError(await http('fill.profile', { id: cardId }))).toBe(true);
  });
});

describe('save / update password prompt RPCs', () => {
  it('new -> commit creates; same again -> none; changed password -> update; decline saves nothing', async () => {
    const { call, callAs } = await setup();
    await call('vault.create', { masterPassword: 'm' });
    const tab = callAs({ kind: 'content', origin: 'https://login.shop.example', tabId: 7 } as SenderContext);
    const otherTab = callAs({ kind: 'content', origin: 'https://login.shop.example', tabId: 8 } as SenderContext);
    const stage = (c: typeof tab, password: string) => c('credentials.stage', { username: 'Ada', password });

    await stage(tab, 'pw-1');
    expect((await otherTab('credentials.pending', {})).action).toBe('none'); // staged per tab
    expect(await tab('credentials.pending', {})).toMatchObject({ action: 'new', username: 'Ada', host: 'login.shop.example' });
    expect((await tab('credentials.commit', { accept: true })).saved).toBe('created');
    const items = (await call('items.list', {})).items;
    expect(items).toHaveLength(1);
    const id = items[0].id;
    expect((await call('secret.reveal', { id, fieldId: 'password' })).value).toBe('pw-1');

    await stage(tab, 'pw-1');
    expect((await tab('credentials.pending', {})).action).toBe('none'); // already saved
    await stage(tab, 'pw-2');
    expect((await tab('credentials.pending', {})).action).toBe('update');
    expect((await tab('credentials.commit', { accept: false })).saved).toBe('none'); // declined
    expect((await call('secret.reveal', { id, fieldId: 'password' })).value).toBe('pw-1');
    await stage(tab, 'pw-2');
    expect((await tab('credentials.commit', { accept: true })).saved).toBe('updated');
    expect((await call('secret.reveal', { id, fieldId: 'password' })).value).toBe('pw-2');
    expect((await call('items.list', {})).items).toHaveLength(1);
  });

  it('refuses extension senders and a different site', async () => {
    const { call, callAs } = await setup();
    await call('vault.create', { masterPassword: 'm' });
    expect(isRpcError(await call('credentials.stage', { username: 'a', password: 'p' }))).toBe(true);
    const a = callAs({ kind: 'content', origin: 'https://a.example', tabId: 1 } as SenderContext);
    const evil = callAs({ kind: 'content', origin: 'https://evil.test', tabId: 1 } as SenderContext);
    await a('credentials.stage', { username: 'u', password: 'p' });
    expect((await evil('credentials.pending', {})).action).toBe('none');
    expect((await evil('credentials.commit', { accept: true })).saved).toBe('none');
    expect((await call('items.list', {})).items).toHaveLength(0);
  });
});

describe('alias RPCs', () => {
  it('a key is only used with the provider it was saved for', async () => {
    installFakeChrome();
    const store = new PassVaultStore(new MemStorage(), { newKdf: fastKdf });
    await store.init();
    const asked: string[] = [];
    const handlers = createHandlers({ store, fetchFn: (async (u: string) => { asked.push(u); return new Response('{}', { status: 500 }); }) as unknown as typeof fetch });
    const call = (method: RpcMethod, payload: unknown): Promise<any> => dispatch(handlers, { __passvault: true, method, payload } as never, { kind: 'extension' });
    await call('vault.create', { masterPassword: 'pw-123456' });
    await store.setAliasApiKey('OLD-KEY'); // as earlier versions stored it
    await call('settings.set', { patch: { aliasProvider: 'simplelogin' } });
    expect(await call('alias.status', {})).toEqual({ configured: true, ready: true, keyFor: 'simplelogin' });
    await call('settings.set', { patch: { aliasProvider: 'addy' } });
    expect(await call('alias.status', {})).toMatchObject({ configured: false, ready: false });
    expect((await call('alias.generate', {})).error).toBe('not-configured');
    expect(asked).toEqual([]);
  });
  it('stores the key sealed, generates via injected fetch, gates content senders', async () => {
    installFakeChrome();
    const store = new PassVaultStore(new MemStorage(), { newKdf: fastKdf });
    await store.init();
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchFn = (async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, headers: init.headers });
      return new Response(JSON.stringify({ alias: 'r4nd0m@simplelogin.com' }), { status: 201 });
    }) as unknown as typeof fetch;
    const handlers = createHandlers({ store, fetchFn });
    const callAs = (sender: SenderContext) => <M extends RpcMethod>(method: M, payload: RpcReq<M>) =>
      dispatch(handlers, { __passvault: true, method, payload }, sender) as Promise<any>;
    const call = callAs({ kind: 'extension' });

    expect((await call('alias.setKey', { apiKey: 'k' })).error).toBe('locked');
    await call('vault.create', { masterPassword: 'master-1' });
    expect((await call('alias.status', {})).configured).toBe(false);
    expect((await call('alias.generate', { hostname: 'shop.example.com' })).error).toBe('not-configured');
    expect((await call('alias.setKey', { apiKey: 'has space' })).ok).toBe(false);
    expect((await call('alias.setKey', { apiKey: ' sl-KEY ' })).ok).toBe(true);
    expect(await call('alias.status', {})).toEqual({ configured: true, ready: false });
    expect((await call('alias.generate', {})).error).toBe('not-configured'); // provider still 'none'
    await call('settings.set', { patch: { aliasProvider: 'simplelogin' } });
    expect((await call('alias.status', {})).ready).toBe(true);
    const r = await call('alias.generate', { hostname: 'shop.example.com' });
    expect(r).toEqual({ ok: true, alias: 'r4nd0m@simplelogin.com' });
    expect(seen[0]?.headers.Authentication).toBe('sl-KEY');
    expect(seen[0]?.url).toContain('hostname=shop.example.com');

    const content = callAs({ kind: 'content', url: 'https://evil.test/', origin: 'https://evil.test' } as SenderContext);
    expect(isRpcError(await content('alias.generate', {}))).toBe(true);

    expect((await call('alias.setKey', { apiKey: '' })).ok).toBe(true);
    expect((await call('alias.status', {})).configured).toBe(false);
  });
});

describe('what a page gets', () => {
  const page = (url: string, extra: object = {}) => classifySender({ id: 'x', url, tab: { id: 1 } as chrome.tabs.Tab, frameId: 0, ...extra }, 'chrome-extension://x/');
  const pw = (id: string, value: string) => ({ id, label: 'Password', kind: 'password' as const, value, concealed: true });
  const user = (id: string, value: string) => ({ id, label: 'E-posta', kind: 'text' as const, value });
  const login = (uri: VaultItem['uris'][number], fields: VaultItem['sections'][number]['fields']): VaultItem => ({ ...item(), uris: [uri], sections: [{ id: 's', fields }] });

  it('a sandboxed document has the address of the site but not its origin: refused', () => {
    expect(page('https://shop.example/mail', { origin: 'null' })).toBeNull();
    expect(page('https://shop.example/mail', { origin: 'https://shop.example' })).toMatchObject({ kind: 'content', origin: 'https://shop.example' });
  });

  it("the page's own address counts only on the origin the browser reports", () => {
    const at = (href: unknown) => classifySender({ id: 'x', url: 'https://x.com/', tab: { id: 1 } as chrome.tabs.Tab }, 'chrome-extension://x/', href);
    expect(at('https://x.com/team/login')).toMatchObject({ origin: 'https://x.com', url: 'https://x.com/team/login' });
    for (const href of ['https://bank.com/', 'nonsense', undefined, 5]) expect(at(href)).toMatchObject({ origin: 'https://x.com', url: 'https://x.com/' });
  });

  it('a hidden field that is not a password is neither typed into the site nor overwritten', () => {
    const f = (label: string) => loginField({ sections: [{ id: 's', fields: [{ ...pw('r', 'v'), label }] }] }, 'password')?.value;
    for (const label of ['Backup code', 'PIN', 'Recovery key', 'Security answer']) expect(f(label)).toBeUndefined();
    for (const label of ['Password', 'password', 'Parola', 'Şifre', 'Passwort', '']) expect(f(label)).toBe('v');
  });

  it('address modes with a path look at the page address', async () => {
    const { call, callAs } = await setup();
    await call('vault.create', { masterPassword: 'm' });
    await call('items.save', { item: login({ href: 'https://x.com/admin', match: 'startsWith' }, [user('a', 'root'), pw('b', 'p1')]) });
    await call('items.save', { item: login({ href: 'https://x.com/login', match: 'exact' }, [user('a', 'ada'), pw('b', 'p2')]) });
    const users = async (url: string) => (await callAs(page(url)!)('items.forOrigin', { origin: '' })).items.map((i: { subtitle: string }) => i.subtitle);
    expect(await users('https://x.com/admin/users')).toEqual(['root']);
    expect(await users('https://x.com/login?next=%2F')).toEqual(['ada']);
    expect(await users('https://x.com/')).toEqual([]);
  });

  describe('save prompt without a user name on the page', () => {
    async function site(...logins: Array<[string, string]>) {
      const { call, callAs } = await setup();
      await call('vault.create', { masterPassword: 'm' });
      for (const [u, p] of logins) await call('items.save', { item: login({ href: 'https://x.com', match: 'host' }, [user('r1', u), ...(p ? [pw('r2', p)] : [])]) });
      const tab = callAs(page('https://x.com/password')!);
      const submit = async (username: string, password: string) => { await tab('credentials.stage', { username, password }); return tab('credentials.pending', {}); };
      const saved = async () => {
        const all = [];
        for (const m of (await call('items.list', {})).items) all.push((await call('items.get', { id: m.id })).item.sections.flatMap((s: { fields: Array<{ value: string }> }) => s.fields.map((f) => f.value)));
        return all.sort();
      };
      return { tab, submit, saved };
    }

    it('a password already saved asks nothing; a changed one updates the only login', async () => {
      const s = await site(['ada', 'old']);
      expect((await s.submit('', 'old')).action).toBe('none');
      expect((await s.submit('', 'new')).action).toBe('update');
      expect((await s.tab('credentials.commit', { accept: true })).saved).toBe('updated');
      expect(await s.saved()).toEqual([['ada', 'new']]);
    });

    it('with two logins the name typed on the step before decides', async () => {
      const s = await site(['ada', 'a1'], ['bob', 'b1']);
      await s.tab('credentials.stage', { username: 'bob', password: '' });
      expect((await s.tab('credentials.pending', {})).action).toBe('none');
      expect((await s.submit('', 'b2')).action).toBe('update');
      await s.tab('credentials.commit', { accept: true });
      expect(await s.saved()).toEqual([['ada', 'a1'], ['bob', 'b2']]);
    });

    it('update adds the password to a login that had none', async () => {
      const s = await site(['ada', '']);
      expect((await s.submit('ada', 'first')).action).toBe('update');
      await s.tab('credentials.commit', { accept: true });
      expect(await s.saved()).toEqual([['ada', 'first']]);
    });
  });
});

describe('passkeys on real sites', () => {
  const b64 = (s: string) => JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/')));
  const flags = (s: string) => atob(s.replace(/-/g, '+').replace(/_/g, '/')).charCodeAt(32);
  async function site(answer: (req: ConsentRequest) => Partial<ConsentResult> = () => ({})) {
    installFakeChrome();
    const store = new PassVaultStore(new MemStorage(), { newKdf: fastKdf });
    await store.init();
    const asked: ConsentRequest[] = [];
    const handlers = createHandlers({ store, requestConsent: async (req) => { asked.push(req); return { id: req.id, approved: true, verified: false, ...answer(req) }; } });
    const from = (origin: string, frameId = 0) => <M extends RpcMethod>(method: M, payload: RpcReq<M>) =>
      dispatch(handlers, { __passvault: true, method, payload }, { kind: 'content', origin, tabId: 1, frameId }) as Promise<any>;
    await store.create('m');
    const create = (origin: string, name = 'ada', more: object = {}) => from(origin)('passkey.create', { origin, options: {
      rp: { id: 'example.com', name: 'Example' }, user: { id: 'dXNlcg', name, displayName: name }, challenge: 'AAAA', pubKeyCredParams: [{ type: 'public-key', alg: -7 }], ...more } });
    const get = { origin: '', options: { challenge: 'AAAA', rpId: 'example.com' } };
    return { store, asked, from, create, get };
  }

  it('works on every subdomain of its rpId, and on no other site', async () => {
    const s = await site();
    expect((await s.create('https://accounts.example.com')).ok).toBe(true);
    for (const o of ['https://accounts.example.com', 'https://www.example.com', 'https://example.com']) expect((await s.from(o)('passkey.get', s.get)).ok, o).toBe(true);
    expect((await s.from('https://example.com.evil.test')('passkey.get', s.get)).ok).toBe(false);
  });

  it('several accounts: the consent window lists them and the chosen one signs', async () => {
    let pick = '';
    const s = await site((req) => (req.accounts ? { accountId: req.accounts.find((a) => a.label === pick)?.id } : {}));
    const ids: Record<string, string> = {};
    for (const n of ['ada', 'bob']) ids[n] = (await s.create('https://example.com', n)).credential.id;
    for (pick of ['ada', 'bob']) expect((await s.from('https://example.com')('passkey.get', s.get)).assertion.id).toBe(ids[pick]);
    expect(s.asked.at(-1)!.accounts!.map((a) => a.label).sort()).toEqual(['ada', 'bob']);
  });

  it('says so when the page is embedded in another site', async () => {
    const s = await site();
    await s.create('https://example.com');
    const client = async (frameId: number, frame?: { crossOrigin: boolean; topOrigin?: string }) =>
      b64((await s.from('https://example.com', frameId)('passkey.get', { ...s.get, frame })).assertion.response.clientDataJSON);
    expect(await client(0)).toMatchObject({ crossOrigin: false });
    expect(await client(5, { crossOrigin: true, topOrigin: 'https://host.test' })).toMatchObject({ crossOrigin: true, topOrigin: 'https://host.test' });
    expect(s.asked.at(-1)!.embeddedIn).toBe('https://host.test');
    expect(await client(5)).toMatchObject({ crossOrigin: true }); // did not say: treated as embedded
    expect(await client(5, { crossOrigin: false })).toMatchObject({ crossOrigin: false });
  });

  it('an already registered key is reported as such; flags of an imported key are repeated', async () => {
    const s = await site();
    const made = await s.create('https://example.com');
    expect(await s.create('https://example.com', 'ada', { excludeCredentials: [{ type: 'public-key', id: made.credential.id }] })).toEqual({ ok: false, error: 'InvalidStateError' });
    const auth = async () => flags((await s.from('https://example.com')('passkey.get', s.get)).assertion.response.authenticatorData);
    expect(await auth()).toBe(0x01);
    const [m] = await s.store.listItems({ type: 'passkey' });
    await s.store.updateItem(m!.id, (it) => ({ ...it, passkey: { ...it.passkey!, backedUp: true } }));
    expect(await auth()).toBe(0x19);
  });

  it('in the menu: lists what fits the page, one pick signs without a window unless the site wants verification', async () => {
    const s = await site();
    const ids = [(await s.create('https://example.com', 'ada')).credential.id, (await s.create('https://example.com', 'bob')).credential.id];
    const page = s.from('https://www.example.com');
    const options = { challenge: 'AAAA', rpId: 'example.com', mediation: 'conditional' };
    const { items } = await page('passkey.candidates', { options });
    expect(items.map((i: { user: string }) => i.user).sort()).toEqual(['ada', 'bob']);
    expect(await s.from('https://evil.test')('passkey.candidates', { options })).toEqual({ items: [], error: 'declined' });
    s.asked.length = 0;
    const pick = (more: object, itemId = items.find((i: { user: string }) => i.user === 'ada').id) => page('passkey.get', { origin: '', options: { ...options, ...more }, itemId });
    expect((await pick({})).assertion.id).toBe(ids[0]);
    expect(s.asked).toHaveLength(0);
    expect((await pick({ userVerification: 'required' })).ok).toBe(false); // the window came, without a password
    expect(s.asked).toHaveLength(1);
    expect((await pick({}, 'someone-else')).ok).toBe(false);
    expect((await page('passkey.get', { origin: '', options })).error).toBe('declined');
    await s.store.lock();
    expect((await page('passkey.candidates', { options })).items).toEqual([]);
  });

  it('a request the page took back closes its window and approves nothing', async () => {
    const closed: number[] = [];
    const env = { openWindow: async () => 42, closeWindow: (id: number) => void closed.push(id), timeoutMs: 5000 };
    const r = requestConsent({ id: 'c1', kind: 'create', rpId: 'a.test', origin: 'https://cancel.test', requestId: '1:0:n' }, env);
    await Promise.resolve();
    await Promise.resolve();
    cancelConsent('1:0:other');
    expect(closed).toEqual([]);
    cancelConsent('1:0:n');
    expect((await r).approved).toBe(false);
    expect(closed).toEqual([42]);
  });
});

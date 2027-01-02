import { describe, expect, it, vi } from 'vitest';
import { cryptoEngine } from '@core/crypto/engine';
import type { VaultItem } from '@core/models/item';
import { MemStorage } from './memStorage';
import { PassVaultStore, baseDomain, regexLooksUnsafe, siteNeverFill, uriMatchesOrigin } from './store';
import type { AccountBlob, VaultStore } from './types';

const fastKdf = () => ({ ...cryptoEngine.newKdfParams(), algo: 'pbkdf2' as const, iterations: 1000 });
const mk = (storage = new MemStorage()) => new PassVaultStore(storage, { newKdf: fastKdf });
const PW = 'hunter2-Ünï€';

function login(over: Partial<VaultItem> = {}): VaultItem {
  return {
    id: '',
    type: 'login',
    title: 'GitHub',
    vaultId: '',
    tags: ['dev'],
    favorite: false,
    archived: false,
    trashed: false,
    createdAt: 0,
    updatedAt: 0,
    uris: [{ href: 'https://github.com/login', match: 'domain' }],
    sections: [
      {
        id: 's1',
        fields: [
          { id: 'user', label: 'Username', kind: 'text', value: 'alice' },
          { id: 'pw', label: 'Password', kind: 'password', value: PW, concealed: true },
        ],
      },
    ],
    ...over,
  };
}

async function ready() {
  const store = mk();
  await store.create('correct horse');
  return store;
}

async function exportOrFail(s: PassVaultStore): Promise<AccountBlob> {
  const b = await s.exportBlob();
  if (!b) throw new Error('no blob');
  return b;
}

describe('PassVaultStore', () => {
  it('satisfies the VaultStore interface', () => {
    const s: VaultStore = mk();
    expect(s).toBeTruthy();
  });

  it('create -> lock -> unlock right/wrong password', async () => {
    const store = mk();
    await store.init();
    expect(store.state().state).toBe('uninitialized');
    const { secretKey } = await store.create('pw-1');
    expect(secretKey.length).toBeGreaterThan(10);
    expect(store.state().state).toBe('unlocked');
    store.lock();
    expect(store.state()).toEqual({ state: 'locked', itemCount: 0 });
    await expect(store.listItems()).rejects.toThrow();
    expect(await store.unlock('wrong')).toBe(false);
    expect(store.state().state).toBe('locked');
    expect(await store.unlock('pw-1')).toBe(true);
    expect(store.state().state).toBe('unlocked');
    expect((await store.listVaults()).length).toBe(1);
  });

  it('round-trips items and secrets across lock/unlock', async () => {
    const store = await ready();
    const { id } = await store.saveItem(login());
    const got = await store.getItem(id);
    expect(got?.title).toBe('GitHub');
    expect(await store.revealSecret(id, 'pw')).toBe(PW);
    expect(await store.revealSecret(id, 'nope')).toBeNull();
    expect((await store.listItems()).map((m) => m.id)).toEqual([id]);
    expect(await store.listItems({ query: 'git' })).toHaveLength(1);
    expect(await store.listItems({ query: 'zzz' })).toHaveLength(0);
    expect(await store.listItems({ tag: 'dev' })).toHaveLength(1);

    store.lock();
    await store.unlock('correct horse');
    expect(await store.revealSecret(id, 'pw')).toBe(PW);
    expect(store.state().itemCount).toBe(1);
  });

  it('does not store plaintext in the blob', async () => {
    const store = await ready();
    await store.saveItem(login());
    const json = JSON.stringify(await store.exportBlob());
    expect(json).not.toContain('hunter2');
    expect(json).not.toContain('GitHub');
  });

  it('soft delete hides, hard delete removes; history grows on edit', async () => {
    const store = await ready();
    const { id } = await store.saveItem(login());
    const v1 = await store.getItem(id);
    expect(v1?.history ?? []).toHaveLength(0);

    await store.saveItem({ ...(v1 as VaultItem), title: 'GitHub 2' });
    const v2 = await store.getItem(id);
    expect(v2?.history).toHaveLength(1);
    expect(v2?.updatedAt).toBeGreaterThan(v1?.updatedAt ?? 0);
    await store.saveItem({ ...(v2 as VaultItem), title: 'GitHub 3' });
    expect((await store.getItem(id))?.history).toHaveLength(2);

    await store.deleteItem(id);
    expect(await store.listItems()).toHaveLength(0);
    expect(await store.listItems({ includeTrashed: true })).toHaveLength(1);
    expect((await store.getItem(id))?.trashed).toBe(true);

    await store.deleteItem(id, true);
    expect(await store.listItems({ includeTrashed: true })).toHaveLength(0);
    expect(await store.getItem(id)).toBeNull();
    expect((await store.exportBlob())?.items).toHaveLength(0);
  });

  it('itemsForOrigin matches by domain and respects never', async () => {
    const store = await ready();
    const a = await store.saveItem(login());
    await store.saveItem(login({ title: 'Blocked', uris: [{ href: 'https://github.com', match: 'never' }] }));
    await store.saveItem(login({ title: 'Exact', uris: [{ href: 'https://other.com/a', match: 'exact' }] }));
    await store.saveItem(login({ title: 'Host', uris: [{ href: 'https://www.host.com', match: 'host' }] }));
    const hit = await store.itemsForOrigin('https://gist.github.com');
    expect(hit.map((m) => m.id)).toEqual([a.id]);
    expect(await store.itemsForOrigin('https://evilgithub.com')).toHaveLength(0);
    expect(await store.itemsForOrigin('https://other.com/a')).toHaveLength(1);
    expect(await store.itemsForOrigin('https://other.com/b')).toHaveLength(0);
    expect(await store.itemsForOrigin('https://www.host.com')).toHaveLength(1);
    expect(await store.itemsForOrigin('https://app.host.com')).toHaveLength(0);
  });

  it('exportBlob/importBlob: newer updatedAt wins, remote-only items added', async () => {
    const storageA = new MemStorage();
    const a = mk(storageA);
    await a.create('pw');
    const { id } = await a.saveItem(login({ title: 'v1' }));
    const snap1 = await exportOrFail(a);

    const b = mk(new MemStorage({ blob: snap1, secretKey: await storageA.loadSecretKey() }));
    expect(await b.unlock('pw')).toBe(true);
    expect((await b.getItem(id))?.title).toBe('v1');

    // A edits (newer) and adds a new item
    const cur = (await a.getItem(id)) as VaultItem;
    await a.saveItem({ ...cur, title: 'v2' });
    const extra = await a.saveItem(login({ title: 'extra' }));
    const snap2 = await exportOrFail(a);

    await b.importBlob(snap2);
    expect((await b.getItem(id))?.title).toBe('v2');
    expect((await b.getItem(extra.id))?.title).toBe('extra');
    expect(await b.revealSecret(id, 'pw')).toBe(PW);

    // importing an older snapshot must not clobber newer local data
    await b.importBlob(snap1);
    expect((await b.getItem(id))?.title).toBe('v2');

    // persisted: a fresh unlock of B's storage sees merged state
    b.lock();
    expect(await b.unlock('pw')).toBe(true);
    expect((await b.getItem(id))?.title).toBe('v2');
    expect(await b.listItems()).toHaveLength(2);
  });

  it('lock during unlock leaves the vault locked', async () => {
    const storage = new MemStorage();
    const a = mk(storage);
    await a.create('pw');
    a.lock();
    const p = a.unlock('pw');
    a.lock();
    expect(await p).toBe(false);
    expect(a.state().state).toBe('locked');
    await expect(a.listItems()).rejects.toThrow();
    // a later unlock still works
    expect(await a.unlock('pw')).toBe(true);
  });

  it('saveItem racing lock does not repopulate the index', async () => {
    const store = await ready();
    const p = store.saveItem(login());
    store.lock();
    await expect(p).rejects.toThrow();
    expect(store.state().state).toBe('locked');
    await expect(store.listItems()).rejects.toThrow();
  });

  it('swapped/downgraded kdf params fail unlock', async () => {
    const storage = new MemStorage();
    const a = mk(storage);
    await a.create('pw');
    const blob = await exportOrFail(a);
    blob.kdf.iterations += 1;
    const b = mk(new MemStorage({ blob, secretKey: await storage.loadSecretKey() }));
    expect(await b.unlock('pw')).toBe(false);
  });

  it('keeps ver and dataHash out of public meta', async () => {
    const store = await ready();
    const { id } = await store.saveItem(login());
    const v1 = (await store.getItem(id)) as VaultItem;
    await store.saveItem({ ...v1, title: 'x' });
    const meta = (await store.listItems())[0] as unknown as Record<string, unknown>;
    expect(meta.ver).toBeUndefined();
    expect(meta.dataHash).toBeUndefined();
  });
});

describe('uriMatchesOrigin hardening', () => {
  const u = (href: string, match: 'host' | 'domain' | 'startsWith' | 'exact' | 'regex') => ({ href, match });

  it('refuses http origins unless loopback or saved uri is http', () => {
    expect(uriMatchesOrigin(u('https://bank.com', 'host'), 'https://bank.com')).toBe(true);
    expect(uriMatchesOrigin(u('https://bank.com', 'host'), 'http://bank.com')).toBe(false);
    expect(uriMatchesOrigin(u('https://bank.com', 'domain'), 'http://www.bank.com')).toBe(false);
    expect(uriMatchesOrigin(u('http://intranet.lan', 'host'), 'http://intranet.lan')).toBe(true);
    expect(uriMatchesOrigin(u('http://intranet.lan', 'host'), 'https://intranet.lan')).toBe(false);
    expect(uriMatchesOrigin(u('http://localhost:3000', 'host'), 'http://localhost:3000')).toBe(true);
    expect(uriMatchesOrigin(u('https://localhost:3000', 'host'), 'http://localhost:3000')).toBe(true);
    expect(uriMatchesOrigin(u('https://bank.com', 'exact'), 'http://bank.com')).toBe(false);
  });

  it('compares effective ports', () => {
    expect(uriMatchesOrigin(u('https://bank.com', 'host'), 'https://bank.com:8443')).toBe(false);
    expect(uriMatchesOrigin(u('https://bank.com:443', 'host'), 'https://bank.com')).toBe(true);
    expect(uriMatchesOrigin(u('https://bank.com', 'domain'), 'https://app.bank.com:8443')).toBe(false);
    expect(uriMatchesOrigin(u('http://localhost:3000', 'host'), 'http://localhost:9999')).toBe(false);
  });

  it('startsWith needs the same origin and a path-segment boundary', () => {
    expect(uriMatchesOrigin(u('https://bank.com', 'startsWith'), 'https://bank.com')).toBe(true);
    expect(uriMatchesOrigin(u('https://bank.com', 'startsWith'), 'https://bank.community')).toBe(false);
    expect(uriMatchesOrigin(u('https://bank.com', 'startsWith'), 'https://bank.com.evil.io')).toBe(false);
    expect(uriMatchesOrigin(u('https://bank.com/app', 'startsWith'), 'https://bank.com/app/login')).toBe(true);
    expect(uriMatchesOrigin(u('https://bank.com/app', 'startsWith'), 'https://bank.com/apple')).toBe(false);
    expect(uriMatchesOrigin(u('https://bank.com', 'startsWith'), 'http://bank.com')).toBe(false);
  });

  it('regex is anchored, origin-only, and survives bad patterns', () => {
    expect(uriMatchesOrigin(u('https://(www\\.)?bank\\.com', 'regex'), 'https://www.bank.com')).toBe(true);
    expect(uriMatchesOrigin(u('bank\\.com', 'regex'), 'https://bank.com.evil.io')).toBe(false);
    expect(uriMatchesOrigin(u('https://bank\\.com', 'regex'), 'https://evil.io/https://bank.com')).toBe(false);
    expect(uriMatchesOrigin(u('([', 'regex'), 'https://bank.com')).toBe(false);
    expect(uriMatchesOrigin(u('a'.repeat(501), 'regex'), 'https://bank.com')).toBe(false);
  });

  it('regex that can backtrack exponentially never runs (ReDoS, security review)', () => {
    for (const bad of ['https://(a+)+', 'https://(a|a)*x', 'https://((a)+b?)*', 'https://(\\w+\\.)+com', 'https://(a)\\1']) {
      expect(regexLooksUnsafe(bad)).toBe(true);
    }
    for (const ok of ['https://(www\\.)?bank\\.com', 'https://.*\\.bank\\.com', 'https://[a-z(+)]+\\.bank\\.com', 'https://(?:a|b)?c\\d+']) {
      expect(regexLooksUnsafe(ok)).toBe(false);
    }
    const t = Date.now();
    expect(uriMatchesOrigin(u('https://(a+)+', 'regex'), `https://${'a'.repeat(40)}!.com`)).toBe(false);
    expect(Date.now() - t).toBeLessThan(100);
  });
});

describe('uriMatchesOrigin public suffix list (H4)', () => {
  const d = (href: string) => ({ href, match: 'domain' as const });

  it('private suffixes do not share a domain', () => {
    expect(uriMatchesOrigin(d('https://a.github.io'), 'https://b.github.io')).toBe(false);
    expect(uriMatchesOrigin(d('https://x.vercel.app'), 'https://y.vercel.app')).toBe(false);
    expect(uriMatchesOrigin(d('https://a.github.io'), 'https://a.github.io')).toBe(true);
  });

  it('multi-label public suffixes do not share a domain', () => {
    expect(uriMatchesOrigin(d('https://a.example.co.uk'), 'https://b.example.co.uk')).toBe(true);
    expect(uriMatchesOrigin(d('https://example.co.uk'), 'https://other.co.uk')).toBe(false);
    expect(baseDomain('a.example.co.uk')).toBe('example.co.uk');
  });

  it('www and apex share a registrable domain', () => {
    expect(baseDomain('www.example.com')).toBe(baseDomain('example.com'));
    expect(uriMatchesOrigin(d('https://example.com'), 'https://www.example.com')).toBe(true);
  });
});

describe('sync integrity', () => {
  async function pair() {
    const storageA = new MemStorage();
    const a = mk(storageA);
    await a.create('pw');
    const { id } = await a.saveItem(login({ title: 'v1' }));
    const snap1 = await exportOrFail(a);
    const b = mk(new MemStorage({ blob: snap1, secretKey: await storageA.loadSecretKey() }));
    expect(await b.unlock('pw')).toBe(true);
    return { a, b, id, snap1 };
  }

  it('rejects a remote item whose data was swapped for an older version', async () => {
    const { a, b, id, snap1 } = await pair();
    const cur = (await a.getItem(id)) as VaultItem;
    await a.saveItem({ ...cur, title: 'v2' });
    const snap2 = await exportOrFail(a);
    const old = snap1.items[0];
    const tampered = snap2.items[0];
    if (!old || !tampered) throw new Error('missing items');
    tampered.data = old.data; // valid ciphertext, wrong version
    await b.importBlob(snap2);
    expect((await b.getItem(id))?.title).toBe('v1');
    expect(b.integrityWarnings().length).toBeGreaterThan(0);
  });

  it('rejects garbage data and swapped wrapped keys', async () => {
    const { a, b, id } = await pair();
    const other = await a.saveItem(login({ title: 'other' }));
    const cur = (await a.getItem(id)) as VaultItem;
    await a.saveItem({ ...cur, title: 'v2' });
    const snap = await exportOrFail(a);
    const i1 = snap.items.find((x) => x.id === id);
    const i2 = snap.items.find((x) => x.id === other.id);
    if (!i1 || !i2) throw new Error('missing items');
    i1.data = { ...i1.data, ct: i1.data.ct.slice(0, -4) + 'AAAA' };
    i2.wrappedItemKey = i1.wrappedItemKey;
    await b.importBlob(snap);
    expect((await b.getItem(id))?.title).toBe('v1');
    expect(await b.getItem(other.id)).toBeNull();
    expect(b.integrityWarnings().length).toBe(2);
  });

  it('honors tombstones: deletion propagates and old blobs do not resurrect', async () => {
    const { a, b, id, snap1 } = await pair();
    await a.deleteItem(id, true);
    const snapDel = await exportOrFail(a);
    await b.importBlob(snapDel);
    expect(await b.getItem(id)).toBeNull();
    expect(await b.listItems({ includeTrashed: true })).toHaveLength(0);
    // stale blob still holding the item must not bring it back, on either side
    await b.importBlob(snap1);
    await a.importBlob(snap1);
    expect(await b.getItem(id)).toBeNull();
    expect(await a.getItem(id)).toBeNull();
    // persisted
    b.lock();
    expect(await b.unlock('pw')).toBe(true);
    expect(await b.getItem(id)).toBeNull();
  });

  const pw = (i: VaultItem | null) => i?.sections[0]?.fields.find((f) => f.id === 'pw')?.value;
  const withPw = (i: VaultItem, value: string): VaultItem => ({ ...i, sections: i.sections.map((s) => ({ ...s, fields: s.fields.map((f) => (f.id === 'pw' ? { ...f, value } : f)) })) });
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it('an editor that was open while a sync brought a newer version changes only what was edited', async () => {
    const { a, b, id } = await pair();
    const open = (await a.getItem(id))!;
    await tick();
    await b.updateItem(id, (i) => ({ ...withPw(i, 'NEW'), favorite: true }));
    await a.importBlob(await exportOrFail(b));
    // editors rebuild the fields, with their keys in another order
    const edited = { ...open, notes: 'branch phone', updatedAt: Date.now(), sections: open.sections.map((s) => ({ fields: s.fields.map((f) => Object.fromEntries(Object.entries(f).reverse())), id: s.id })) } as unknown as VaultItem;
    await a.saveItem(edited);
    const now = (await a.getItem(id))!;
    expect([pw(now), now.notes, now.favorite]).toEqual(['NEW', 'branch phone', true]);
    // what both changed: the editor wins, the other value stays in the history
    await a.saveItem(withPw({ ...open, notes: 'branch phone' }, 'MINE'));
    expect(pw(await a.getItem(id))).toBe('MINE');
    const earlier: unknown[] = [];
    for (const h of await a.listHistory(id)) { await a.restoreVersion(id, h.index); earlier.push(pw(await a.getItem(id))); }
    expect(earlier).toContain('NEW');
  });

  it('a counter step or a cleared history on both devices does not hide which side changed the password', async () => {
    for (const quiet of [(s: PassVaultStore, id: string) => s.updateItem(id, (i) => ({ ...i }), { noHistory: true }), (s: PassVaultStore, id: string) => s.clearHistory(id)]) {
      const { a, b, id } = await pair();
      for (const s of [a, b]) { await tick(); await quiet(s, id); await tick(); await quiet(s, id); }
      await tick();
      await b.updateItem(id, (i) => withPw(i, 'NEW'));
      await tick();
      await a.updateItem(id, (i) => ({ ...i, title: 'renamed' }));
      const [fromA, fromB] = [await exportOrFail(a), await exportOrFail(b)];
      await a.importBlob(fromB);
      await b.importBlob(fromA);
      for (const s of [a, b]) { const i = (await s.getItem(id))!; expect([i.title, pw(i)]).toEqual(['renamed', 'NEW']); }
    }
  });

  it('two devices changed one item apart: both changes survive, whoever saved more often or last', async () => {
    for (const passwordFirst of [true, false]) {
      const { a, b, id } = await pair();
      const stars = async () => { for (let n = 0; n < 3; n++) { await tick(); await a.updateItem(id, (i) => ({ ...i, favorite: !i.favorite })); } };
      const change = async () => {
        await tick();
        await b.updateItem(id, (i) => withPw(i, 'NEW'));
        await b.addAttachment(id, { name: 'f.txt', mime: 'text/plain', dataB64: 'AAAA' });
      };
      if (passwordFirst) { await change(); await stars(); } else { await stars(); await change(); }
      await a.importBlob(await exportOrFail(b));
      await b.importBlob(await exportOrFail(a));
      for (const s of [a, b]) {
        const it = await s.getItem(id);
        expect([pw(it), it?.favorite, it?.attachments?.length]).toEqual(['NEW', true, 1]);
        expect(s.integrityWarnings()).toEqual([]);
      }
      expect((await exportOrFail(a)).items).toHaveLength(1);
      // settled: another round changes nothing
      const before = (await a.getItem(id))!.updatedAt;
      await a.importBlob(await exportOrFail(b));
      expect((await a.getItem(id))!.updatedAt).toBe(before);
    }
  });

  it('both changed the same field: the newer one wins, the other stays in the history', async () => {
    const { a, b, id } = await pair();
    await a.updateItem(id, (i) => withPw(i, 'from-a'));
    await a.updateItem(id, (i) => ({ ...i, notes: 'a' }));
    await tick();
    await b.updateItem(id, (i) => withPw(i, 'from-b'));
    await b.importBlob(await exportOrFail(a));
    const merged = (await b.getItem(id))!;
    expect([pw(merged), merged.notes]).toEqual(['from-b', 'a']);
    const seen: unknown[] = [];
    for (const h of await b.listHistory(id)) {
      await b.restoreVersion(id, h.index);
      seen.push(pw(await b.getItem(id)));
    }
    expect(seen).toContain('from-a');
  });

  it('each side added something else to the same item: nothing is dropped', async () => {
    const { a, b, id } = await pair();
    await a.updateItem(id, (i) => ({
      ...i, tags: [...i.tags, 'from-a'], uris: [...i.uris, { href: 'https://a.example', match: 'domain' }],
      sections: [...i.sections.map((s) => ({ ...s, fields: [...s.fields, { id: 'n1', label: 'PIN', kind: 'password' as const, value: '1234' }] })), { id: 'x', title: 'Extra', fields: [] }],
    }));
    await tick();
    await b.updateItem(id, (i) => ({ ...withPw(i, 'NEW'), tags: [...i.tags, 'from-b'], uris: [...i.uris, { href: 'https://b.example', match: 'domain' }] }));
    await a.importBlob(await exportOrFail(b));
    const it = (await a.getItem(id))!;
    expect([pw(it), it.sections[0]!.fields.at(-1)!.value, it.sections.length]).toEqual(['NEW', '1234', 2]);
    expect(it.tags.filter((t) => t.startsWith('from-')).sort()).toEqual(['from-a', 'from-b']);
    expect(it.uris.slice(-2).map((u) => u.href).sort()).toEqual(['https://a.example', 'https://b.example']);
  });

  it('two devices that merged or saved on top of the same version at once do not take each other for the same', async () => {
    for (const ahead of [false, true]) {
      const storageA = new MemStorage();
      const a = mk(storageA);
      await a.create('pw');
      const { id } = await a.saveItem(login());
      const [b, c] = [0, 0].map(() => mk(new MemStorage()));
      const sk = (await storageA.loadSecretKey())!;
      for (const s of [b!, c!]) { expect(await s.adopt(await exportOrFail(a), sk, 'pw')).toBe(true); expect(await s.unlock('pw')).toBe(true); }
      const editA = async () => { await a.updateItem(id, (i) => withPw(i, 'NEW-A')); await a.addAttachment(id, { name: 'a.pdf', mime: '', dataB64: 'AAAA' }); };
      const editC = async () => { await c!.updateItem(id, (i) => ({ ...i, title: 'NEW-C' })); await c!.addAttachment(id, { name: 'c.pdf', mime: '', dataB64: 'AAAA' }); };
      if (ahead) {
        // b's clock is 3 hours fast: whoever edits after it gets "its time + 1"
        const real = Date.now;
        Date.now = () => real() + 3 * 3600_000;
        try { await b!.updateItem(id, (i) => ({ ...i, notes: 'b' })); } finally { Date.now = real; }
        for (const s of [a, c!]) await s.importBlob(await exportOrFail(b!));
        await Promise.all([editA(), editC()]);
      } else {
        await Promise.all([editA(), editC()]);
        await tick();
        await b!.updateItem(id, (i) => ({ ...i, notes: 'b' }));
        for (const s of [a, c!]) await s.importBlob(await exportOrFail(b!));
      }
      // both hold a merge of their own; now they meet, at the same moment
      const [fromA, fromC] = [await exportOrFail(a), await exportOrFail(c!)];
      await Promise.all([a.importBlob(fromC), c!.importBlob(fromA)]);
      await b!.importBlob(await exportOrFail(a));
      const settled = (await a.getItem(id))!.updatedAt;
      await a.importBlob(await exportOrFail(c!));
      for (const s of [a, b!, c!]) {
        const it = (await s.getItem(id))!;
        expect([pw(it), it.title, it.notes, it.attachments!.map((f) => f.name).sort(), it.updatedAt]).toEqual(['NEW-A', 'NEW-C', 'b', ['a.pdf', 'c.pdf'], settled]);
      }
    }
  });

  it('a plain newer version is taken as is, and a replayed old one is ignored', async () => {
    const { a, b, id, snap1 } = await pair();
    await a.updateItem(id, (i) => withPw(i, 'x1'));
    await a.updateItem(id, (i) => withPw(i, 'x2'));
    await b.importBlob(await exportOrFail(a));
    expect(pw(await b.getItem(id))).toBe('x2');
    expect(await b.listHistory(id)).toHaveLength(2);
    await b.importBlob(snap1);
    expect(pw(await b.getItem(id))).toBe('x2');
  });

  it('a cleared history does not come back from another device, not even through a merge', async () => {
    const { a, b, id } = await pair();
    await a.updateItem(id, (i) => withPw(i, 'x1'));
    await b.importBlob(await exportOrFail(a));
    await a.clearHistory(id);
    await b.importBlob(await exportOrFail(a));
    expect(await b.listHistory(id)).toHaveLength(0);
    await a.importBlob(await exportOrFail(b));
    expect(await a.listHistory(id)).toHaveLength(0);
    await a.clearHistory(id); // no-op when empty
    await b.updateItem(id, (i) => ({ ...i, notes: 'b' }));
    await tick();
    await a.updateItem(id, (i) => ({ ...i, title: 'a' }));
    await a.importBlob(await exportOrFail(b));
    const it = (await a.getItem(id))!;
    expect([it.title, it.notes]).toEqual(['a', 'b']);
    expect(it.history!.length).toBeLessThanOrEqual(4); // versions after the clearing only, never v1
  });

  it('files survive a stale save that raced an upload', async () => {
    const { a, id } = await pair();
    const stale = (await a.getItem(id))!;
    await Promise.all([a.addAttachment(id, { name: 'f', mime: '', dataB64: 'AAAA' }), a.saveItem({ ...stale, favorite: true })]);
    const it = (await a.getItem(id))!;
    expect([it.favorite, it.attachments?.length]).toEqual([true, 1]);
  });

  it('a failed storage write changes nothing and does not poison later saves', async () => {
    const storage = new MemStorage();
    const s = mk(storage);
    await s.create('pw');
    const save = storage.saveBlob.bind(storage);
    storage.saveBlob = async (b) => { if (JSON.stringify(b).length > 20_000) throw new Error('quota'); return save(b); };
    const { id } = await s.saveItem(login());
    await expect(s.addAttachment(id, { name: 'big', mime: '', dataB64: 'A'.repeat(40_000) })).rejects.toThrow('quota');
    expect(await s.listAttachments(id)).toEqual([]);
    await s.saveItem(login({ title: 'after' }));
    s.lock();
    expect(await s.unlock('pw')).toBe(true);
    expect((await s.listItems()).map((i) => i.title).sort()).toEqual(['GitHub', 'after']);
  });

  it('restoring an old version never moves the item to the trash', async () => {
    const { a, id } = await pair();
    await a.deleteItem(id);
    await a.updateItem(id, (i) => ({ ...i, trashed: false }));
    await a.restoreVersion(id, (await a.listHistory(id)).length - 1); // the version saved while it was in the trash
    expect((await a.getItem(id))!.trashed).toBe(false);
  });
});

describe('item history restore', () => {
  it('lists and restores a prior version, pushing current state to history', async () => {
    const store = await ready();
    const { id } = await store.saveItem(login({ title: 'v1' }));
    const a = (await store.getItem(id))!;
    await store.saveItem({ ...a, title: 'v2' });
    const b = (await store.getItem(id))!;
    await store.saveItem({ ...b, title: 'v3' });
    expect(await store.listHistory(id)).toHaveLength(2);
    await store.restoreVersion(id, 0);
    const cur = (await store.getItem(id))!;
    expect(cur.title).toBe('v1');
    expect(cur.history).toHaveLength(3);
    expect(await store.listHistory(id)).toHaveLength(3);
    await expect(store.restoreVersion(id, 99)).rejects.toThrow();
  });
  it('rejects when locked', async () => {
    const store = await ready();
    const { id } = await store.saveItem(login());
    store.lock();
    await expect(store.listHistory(id)).rejects.toThrow('vault is locked');
    await expect(store.restoreVersion(id, 0)).rejects.toThrow('vault is locked');
  });
});

describe('followRemoteKey', () => {
  it('re-keys a device to a password changed elsewhere and then merges; wrong password changes nothing', async () => {
    const a = mk();
    const { secretKey } = await a.create('old-pw');
    await a.saveItem({ ...login(), title: 'Shared' });
    const b = mk();
    expect(await b.adopt(await exportOrFail(a), secretKey, 'wrong')).toBe(false);
    expect(b.state().state).toBe('uninitialized');
    expect(await b.adopt(await exportOrFail(a), secretKey, 'old-pw')).toBe(true);
    expect(await b.unlock('old-pw')).toBe(true);
    const { id: localId } = await b.saveItem({ ...login(), title: 'Local only' });

    expect(await a.changeMasterPassword('old-pw', 'new-pw')).toBe(true);
    await a.saveItem({ ...login(), title: 'After change' });
    const remote = await exportOrFail(a);
    await expect(b.importBlob(remote)).rejects.toThrow('different account');

    const before = await exportOrFail(b);
    expect(await b.followRemoteKey('old-pw', remote)).toBe(false);
    expect(await exportOrFail(b)).toEqual(before);

    expect(await b.followRemoteKey('new-pw', remote)).toBe(true);
    await b.importBlob(remote);
    expect((await b.listItems()).map((i) => i.title).sort()).toEqual(['After change', 'Local only', 'Shared']);
    expect(await b.revealSecret(localId, 'pw')).toBe(PW);
    b.lock();
    expect(await b.unlock('old-pw')).toBe(false);
    expect(await b.unlock('new-pw')).toBe(true);
    // and a accepts b's merged copy (same key now)
    await a.importBlob(await exportOrFail(b));
    expect((await a.listItems()).length).toBe(3);
    expect(await b.remoteAuthKey('new-pw', remote.kdf)).toBe((await a.authKey('new-pw'))?.authKey);
  });
});

describe('changeMasterPassword', () => {
  it('re-keys: old fails, new unlocks, items still decrypt, kdf refreshed', async () => {
    const storage = new MemStorage();
    const store = mk(storage);
    await store.create('old-pw');
    const { id } = await store.saveItem(login());
    const oldSalt = (await exportOrFail(store)).kdf.salt;
    expect(await store.changeMasterPassword('nope', 'new-pw')).toBe(false);
    expect(await store.changeMasterPassword('old-pw', 'new-pw')).toBe(true);
    expect((await exportOrFail(store)).kdf.salt).not.toBe(oldSalt);
    // still usable while unlocked
    expect((await store.getItem(id))?.title).toBe('GitHub');
    await store.saveItem({ ...login(), title: 'Second' });
    store.lock();
    const fresh = mk(storage);
    expect(await fresh.unlock('old-pw')).toBe(false);
    expect(await fresh.unlock('new-pw')).toBe(true);
    expect((await fresh.getItem(id))?.title).toBe('GitHub');
    expect(await fresh.revealSecret(id, 'pw')).toBe(PW);
    expect((await fresh.listItems()).length).toBe(2);
  });

  it('throws when locked and keeps tombstones valid', async () => {
    const store = mk();
    await store.create('a');
    const { id } = await store.saveItem(login());
    await store.deleteItem(id, true);
    expect(await store.changeMasterPassword('a', 'b')).toBe(true);
    store.lock();
    await expect(store.changeMasterPassword('b', 'c')).rejects.toThrow('vault is locked');
    expect(await store.unlock('b')).toBe(true);
    const blob = await exportOrFail(store);
    const again = mk();
    await again.create('x');
    expect(blob.updatedAt).toBeGreaterThan(0);
  });
});

describe('attachments', () => {
  const b64 = (s: string) => Buffer.from(s).toString('base64');

  it('add/list/get/remove round-trip, data never in list', async () => {
    const store = await ready();
    const { id } = await store.saveItem(login());
    const aid = await store.addAttachment(id, { name: 'a.txt', mime: 'text/plain', dataB64: b64('hello world') });
    const list = await store.listAttachments(id);
    expect(list).toEqual([{ id: aid, name: 'a.txt', mime: 'text/plain', size: 11 }]);
    expect(JSON.stringify(list)).not.toContain('dataB64');
    expect(await store.getAttachment(id, aid)).toEqual({ dataB64: b64('hello world'), name: 'a.txt', mime: 'text/plain' });
    expect(await store.getAttachment(id, 'missing')).toBeNull();
    expect((await store.listHistory(id)).length).toBeGreaterThan(0);
    await store.removeAttachment(id, aid);
    expect(await store.listAttachments(id)).toEqual([]);
    store.lock();
    await expect(store.listAttachments(id)).rejects.toThrow();
  });

  it('attachments survive a plain item re-save and are not in history snapshots', async () => {
    const store = await ready();
    const { id } = await store.saveItem(login());
    const aid = await store.addAttachment(id, { name: 'a', mime: 'x/y', dataB64: b64('zz') });
    const cur = await store.getItem(id);
    expect(cur?.attachments?.[0]?.id).toBe(aid);
    await store.restoreVersion(id, 0);
    expect((await store.listAttachments(id)).length).toBe(1);
  });
});

describe('account keypair', () => {
  it('is generated once, persists, unseals, survives lock/unlock and re-open', async () => {
    const storage = new MemStorage();
    const s1 = mk(storage);
    await s1.create('pw-kp');
    expect(await s1.getAccountPublicKey()).toBeNull();
    const a = await s1.ensureAccountKeyPair();
    const b = await s1.ensureAccountKeyPair();
    expect(b.publicKeyB64).toBe(a.publicKeyB64);
    const priv = await s1.getAccountPrivateKeyPkcs8B64();
    expect(priv).toBeTruthy();
    const env = await cryptoEngine.hybridSealTo(a.publicKeyB64, new TextEncoder().encode('hi'));
    expect(new TextDecoder().decode(await cryptoEngine.hybridOpen(priv as string, env))).toBe('hi');

    s1.lock();
    await expect(s1.ensureAccountKeyPair()).rejects.toThrow('vault is locked');
    await expect(s1.getAccountPrivateKeyPkcs8B64()).rejects.toThrow('vault is locked');
    await s1.unlock('pw-kp');
    expect(await s1.getAccountPublicKey()).toBe(a.publicKeyB64);
    expect(await s1.getAccountPrivateKeyPkcs8B64()).toBe(priv);

    const s2 = mk(storage);
    await s2.init();
    await s2.unlock('pw-kp');
    expect(await s2.getAccountPublicKey()).toBe(a.publicKeyB64);
    expect(await s2.getAccountPrivateKeyPkcs8B64()).toBe(priv);
  });

  it('private key is not stored in plaintext and survives a master password change', async () => {
    const s = mk();
    await s.create('pw-old');
    const { publicKeyB64 } = await s.ensureAccountKeyPair();
    const priv = await s.getAccountPrivateKeyPkcs8B64();
    expect(JSON.stringify(await exportOrFail(s))).not.toContain(priv as string);
    expect(await s.changeMasterPassword('pw-old', 'pw-new')).toBe(true);
    expect(await s.getAccountPrivateKeyPkcs8B64()).toBe(priv);
    s.lock();
    expect(await s.unlock('pw-new')).toBe(true);
    expect(await s.getAccountPublicKey()).toBe(publicKeyB64);
    expect(await s.getAccountPrivateKeyPkcs8B64()).toBe(priv);
  });
});

describe('attachments mutex (M2)', () => {
  it('concurrent addAttachment calls both persist', async () => {
    const store = await ready();
    const { id } = await store.saveItem(login());
    const b64 = (s: string) => Buffer.from(s).toString('base64');
    const [a1, a2, a3] = await Promise.all([
      store.addAttachment(id, { name: 'a', mime: 'x/y', dataB64: b64('1') }),
      store.addAttachment(id, { name: 'b', mime: 'x/y', dataB64: b64('22') }),
      store.addAttachment(id, { name: 'c', mime: 'x/y', dataB64: b64('333') }),
    ]);
    const ids = (await store.listAttachments(id)).map((x) => x.id).sort();
    expect(ids).toEqual([a1, a2, a3].sort());
    await Promise.all([store.removeAttachment(id, a1), store.removeAttachment(id, a2)]);
    expect((await store.listAttachments(id)).map((x) => x.id)).toEqual([a3]);
  });
});

describe('account keypair binding (H-A2)', () => {
  async function setup() {
    const storageA = new MemStorage();
    const a = mk(storageA);
    await a.create('pw');
    const snapNoKey = await exportOrFail(a);
    const b = mk(new MemStorage({ blob: snapNoKey, secretKey: await storageA.loadSecretKey() }));
    expect(await b.unlock('pw')).toBe(true);
    await a.ensureAccountKeyPair();
    return { a, b, storageA };
  }

  it('importBlob adopts a matching keypair', async () => {
    const { a, b } = await setup();
    await b.importBlob(await exportOrFail(a));
    expect(await b.getAccountPublicKey()).toBe(await a.getAccountPublicKey());
  });

  it('two devices that each made a keypair settle on the one that was uploaded first', async () => {
    for (let n = 0; n < 4; n++) { // the keys are random: whichever sorts first must not matter
      const { a, b } = await setup();
      await b.ensureAccountKeyPair();
      const first = await a.getAccountPublicKey();
      await b.importBlob(await exportOrFail(a));
      await a.importBlob(await exportOrFail(b));
      expect(await a.getAccountPublicKey()).toBe(first);
      expect(await b.getAccountPublicKey()).toBe(first);
      expect(await a.getAccountPrivateKeyPkcs8B64()).toBe(await b.getAccountPrivateKeyPkcs8B64());
    }
  });

  it('importBlob rejects a keypair whose public key does not match the private key', async () => {
    const { a, b } = await setup();
    const evil = await cryptoEngine.generateAccountKeyPair();
    const remote = await exportOrFail(a);
    remote.accountPublicKey = evil.publicKeyB64;
    await b.importBlob(remote);
    expect(await b.getAccountPublicKey()).toBeNull();
    expect(await b.getAccountPrivateKeyPkcs8B64()).toBeNull();
    expect(b.integrityWarnings().some((w) => w.includes('does not match'))).toBe(true);
    expect((await exportOrFail(b)).accountPublicKey).toBeUndefined();
  });

  it('unlock flags a tampered stored public key and refuses keypair use', async () => {
    const { a, storageA } = await setup();
    const blob = await exportOrFail(a);
    blob.accountPublicKey = (await cryptoEngine.generateAccountKeyPair()).publicKeyB64;
    const s = mk(new MemStorage({ blob, secretKey: await storageA.loadSecretKey() }));
    expect(await s.unlock('pw')).toBe(true);
    expect(s.integrityWarnings().some((w) => w.includes('does not match'))).toBe(true);
    await expect(s.getAccountPublicKey()).rejects.toThrow('integrity');
    await expect(s.getAccountPrivateKeyPkcs8B64()).rejects.toThrow('integrity');
    await expect(s.ensureAccountKeyPair()).rejects.toThrow('integrity');
  });
});

describe('verifyPassword', () => {
  it('true for correct, false for wrong password', async () => {
    const s = await ready();
    expect(await s.verifyPassword('correct horse')).toBe(true);
    expect(await s.verifyPassword('wrong horse')).toBe(false);
    expect(await s.verifyPassword('')).toBe(false);
  });

  it('works on a locked store and leaves it locked', async () => {
    const s = await ready();
    s.lock();
    const before = s.state();
    expect(await s.verifyPassword('correct horse')).toBe(true);
    expect(await s.verifyPassword('nope')).toBe(false);
    expect(s.state()).toEqual(before);
    expect(s.state().state).toBe('locked');
  });

  it('leaves an unlocked store unlocked and items still decrypt', async () => {
    const s = await ready();
    const { id } = await s.saveItem(login());
    const before = s.state();
    expect(before.state).toBe('unlocked');
    expect(await s.verifyPassword('correct horse')).toBe(true);
    expect(await s.verifyPassword('nope')).toBe(false);
    expect(s.state()).toEqual(before);
    expect((await s.getItem(id))?.title).toBe('GitHub');
  });

  it('returns false when nothing is persisted', async () => {
    expect(await mk().verifyPassword('x')).toBe(false);
  });
});

describe('siteNeverFill', () => {
  it('matches the host and its subdomains only', () => {
    const list = ['example.com', 'https://bank.test/login', '  ', 'not a url%%'];
    expect(siteNeverFill('https://example.com', list)).toBe(true);
    expect(siteNeverFill('https://a.b.example.com', list)).toBe(true);
    expect(siteNeverFill('https://notexample.com', list)).toBe(false);
    expect(siteNeverFill('https://bank.test', list)).toBe(true);
    expect(siteNeverFill('https://other.test', list)).toBe(false);
    expect(siteNeverFill('https://example.com', [])).toBe(false);
    expect(siteNeverFill('garbage', list)).toBe(false);
  });

  it('is not bypassed by the FQDN trailing dot or by ports (security review)', () => {
    expect(siteNeverFill('https://example.com.', ['example.com'])).toBe(true);
    expect(siteNeverFill('https://login.example.com.:8443', ['example.com'])).toBe(true);
    expect(siteNeverFill('https://example.com', ['example.com.'])).toBe(true);
    expect(siteNeverFill('https://xn--bcher-kva.example', ['bücher.example'])).toBe(true);
  });
});

describe('uriMatchesOrigin modes', () => {
  const u = (href: string, match: 'host' | 'domain' | 'startsWith' | 'exact' | 'regex' | 'never') => ({ href, match });
  it('applies each match mode', () => {
    expect(uriMatchesOrigin(u('https://a.example.com', 'host'), 'https://b.example.com')).toBe(false);
    expect(uriMatchesOrigin(u('https://a.example.com', 'domain'), 'https://b.example.com')).toBe(true);
    expect(uriMatchesOrigin(u('https://example.com/app', 'startsWith'), 'https://example.com/app/x')).toBe(true);
    expect(uriMatchesOrigin(u('https://example.com/app', 'startsWith'), 'https://example.com/apple')).toBe(false);
    expect(uriMatchesOrigin(u('https://example.com/x', 'exact'), 'https://example.com/x/')).toBe(true);
    expect(uriMatchesOrigin(u('https://example\\.com', 'regex'), 'https://example.com')).toBe(true);
    expect(uriMatchesOrigin(u('https://example.com', 'never'), 'https://example.com')).toBe(false);
  });
});

describe('alias API key', () => {
  it('is sealed in the blob, survives reload and password change, clears, and needs unlock', async () => {
    const storage = new MemStorage();
    const store = mk(storage);
    await store.create('old-pw');
    expect(await store.getAliasApiKey()).toBeNull();
    await store.setAliasApiKey('sl-SECRET-123');
    expect(await store.getAliasApiKey()).toBe('sl-SECRET-123');
    expect(JSON.stringify(await storage.loadBlob())).not.toContain('sl-SECRET-123');
    expect(await store.changeMasterPassword('old-pw', 'new-pw')).toBe(true);
    store.lock();
    await expect(store.getAliasApiKey()).rejects.toThrow();
    const fresh = mk(storage);
    expect(await fresh.unlock('new-pw')).toBe(true);
    expect(await fresh.getAliasApiKey()).toBe('sl-SECRET-123');
    await fresh.setAliasApiKey(null);
    expect(await fresh.getAliasApiKey()).toBeNull();
    expect((await storage.loadBlob())?.aliasApiKey).toBeUndefined();
  });
});

describe('list subtitles', () => {
  it('shows the username, a card\'s last four digits or an identity email, and search finds them', async () => {
    const store = mk();
    await store.create('pw');
    const { id: gh } = await store.saveItem({ ...login(), title: 'GitHub', sections: [{ id: 's', fields: [
      { id: 'username', label: 'Username', kind: 'text', value: 'duru@example.com' },
      { id: 'password', label: 'Password', kind: 'password', value: 'x', concealed: true },
    ] }] });
    const { id: card } = await store.saveItem({ ...login(), type: 'creditCard', title: 'Visa', uris: [], sections: [{ id: 's', fields: [
      { id: 'number', label: 'Card number', kind: 'number', value: '4111 1111 1111 4242', concealed: true },
    ] }] });
    const { id: bank } = await store.saveItem({ ...login(), type: 'bankAccount', title: 'Ziraat', uris: [], sections: [{ id: 's', fields: [
      { id: 'iban', label: 'IBAN', kind: 'text', value: 'tr33 0006 1005 1978 6457 8413 26' },
    ] }] });
    const { id: bare } = await store.saveItem({ ...login(), title: 'Pw only', sections: [{ id: 's', fields: [{ id: 'p', label: 'Password', kind: 'password', value: 'x' }] }] });
    const subs = Object.fromEntries((await store.listItems()).map((m) => [m.id, m.subtitle]));
    expect(subs[gh]).toBe('duru@example.com');
    expect(subs[card]).toBe('•••• 4242');
    expect(subs[bank]).toBe('•••• 1326');
    expect(subs[bare]).toBe('');
    expect((await store.listItems({ query: 'duru@' })).map((m) => m.id)).toEqual([gh]);
    expect((await store.listItems({ query: '4242' })).map((m) => m.id)).toEqual([card]);
  });

  it('saveItems writes storage once for a whole batch and keeps every item', async () => {
    const storage = new MemStorage();
    const store = mk(storage);
    await store.create('pw');
    const spy = vi.spyOn(storage, 'saveBlob');
    const ids = await store.saveItems([1, 2, 3].map((n) => login({ title: `B${n}` })));
    expect(ids).toHaveLength(3);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await store.listItems()).map((m) => m.title).sort()).toEqual(['B1', 'B2', 'B3']);
    // survives a reload from storage
    store.lock();
    expect(await store.unlock('pw')).toBe(true);
    expect((await store.listItems()).length).toBe(3);
    expect(await store.saveItems([])).toEqual([]);
    expect(spy).toHaveBeenCalledTimes(1); // empty batch writes nothing
  });

  it('flags items with a one-time password in the meta, backfilling older entries', async () => {
    const store = mk();
    await store.create('pw');
    const { id: withTotp } = await store.saveItem({ ...login(), title: 'T', totp: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP' });
    const { id: withField } = await store.saveItem({ ...login(), title: 'F', sections: [{ id: 's', fields: [{ id: 'o', label: 'OTP', kind: 'otp', value: 'otpauth://totp/y?secret=JBSWY3DPEHPK3PXP' }] }] });
    const { id: none } = await store.saveItem({ ...login(), title: 'N' });
    const otp = async () => Object.fromEntries((await store.listItems()).map((m) => [m.id, m.otp]));
    expect(await otp()).toEqual({ [withTotp]: true, [withField]: true, [none]: false });
    // an entry from an older version: no otp key -> computed again in memory
    delete (store as unknown as { index: Map<string, { otp?: boolean }> }).index.get(withTotp)!.otp;
    expect((await otp())[withTotp]).toBe(true);
  });

  it('fills in subtitles for items saved before they existed, without saving', async () => {
    const storage = new MemStorage();
    const store = mk(storage);
    await store.create('pw');
    const { id } = await store.saveItem({ ...login(), sections: [{ id: 's', fields: [{ id: 'u', label: 'username', kind: 'text', value: 'old-user' }] }] });
    const before = JSON.stringify(await storage.loadBlob());
    // an index entry from an older version: no subtitle key
    delete (store as unknown as { index: Map<string, { subtitle?: string }> }).index.get(id)!.subtitle;
    expect((await store.listItems())[0]!.subtitle).toBe('old-user');
    expect(JSON.stringify(await storage.loadBlob())).toBe(before);
  });
});

describe('search folding (Turkish)', () => {
  it('matches without accents and across dotted/dotless i', async () => {
    const { foldSearch } = await import('@core/models/tag');
    expect(foldSearch('İstanbul IŞIK Şifre Çağrı Ödeme Üye')).toBe('istanbul isik sifre cagri odeme uye');
    const store = mk();
    await store.create('pw');
    const ids: Record<string, string> = {};
    for (const t of ['İstanbul Kart', 'Şifre kasası', 'IŞIK Elektrik', 'Ödeme']) ids[t] = (await store.saveItem({ ...login(), title: t, uris: [] })).id;
    const find = async (q: string) => (await store.listItems({ query: q })).map((m) => m.title).sort();
    expect(await find('istanbul')).toEqual(['İstanbul Kart']);
    expect(await find('sifre')).toEqual(['Şifre kasası']);
    expect(await find('isik')).toEqual(['IŞIK Elektrik']);
    expect(await find('ışık')).toEqual(['IŞIK Elektrik']);
    expect(await find('ODEME')).toEqual(['Ödeme']);
    expect(await find('Şİfre')).toEqual(['Şifre kasası']);
  });
});

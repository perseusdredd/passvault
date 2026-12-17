import { describe, expect, it } from 'vitest';
import type { ItemMeta } from '@core/models/item';
import { allTags, filterItems, groupItems, markUsed, parseUsed, sortItems, httpOrigin } from './logic';

function meta(over: Partial<ItemMeta> & { id: string; title: string }): ItemMeta {
  return {
    type: 'login', vaultId: 'v1', tags: [], favorite: false, archived: false, trashed: false,
    createdAt: 1, updatedAt: 1, ...over,
  };
}

const items: ItemMeta[] = [
  meta({ id: 'g', title: 'GitHub', tags: ['dev', 'work'], updatedAt: 5 }),
  meta({ id: 'a', title: 'amazon', favorite: true, tags: ['shop'], updatedAt: 9 }),
  meta({ id: 'm', title: 'Mail', tags: ['work'], updatedAt: 2 }),
  meta({ id: 't', title: 'Trash', tags: ['dev'], trashed: true }),
];

describe('favorites / tag filters', () => {
  it('favoritesOnly keeps only favorites', () => {
    expect(filterItems(items, { favoritesOnly: true }).map((i) => i.id)).toEqual(['a']);
  });
  it('tag keeps items carrying that tag and still hides trash', () => {
    expect(filterItems(items, { tag: 'dev' }).map((i) => i.id)).toEqual(['g']);
    expect(filterItems(items, { tag: 'work', favoritesOnly: true })).toEqual([]);
    expect(filterItems(items, { tag: null }).length).toBe(3);
  });
  it('allTags is distinct and sorted', () => {
    expect(allTags(items)).toEqual(['dev', 'shop', 'work']);
    expect(allTags([])).toEqual([]);
  });
});

describe('sort options', () => {
  it('used: most recent first, never-used last A-Z', () => {
    const s = sortItems(items.slice(0, 3), 'used', { m: 50, g: 10 });
    expect(s.map((i) => i.id)).toEqual(['m', 'g', 'a']);
  });
  it('updated: newest change first', () => {
    expect(sortItems(items.slice(0, 3), 'updated').map((i) => i.id)).toEqual(['a', 'g', 'm']);
  });
  it('flat grouping keeps the given order in one unlabeled group', () => {
    const order = sortItems(items.slice(0, 3), 'updated');
    const g = groupItems(order, 'flat');
    expect(g).toHaveLength(1);
    expect(g[0]?.label).toBe('');
    expect(g[0]?.items.map((i) => i.id)).toEqual(['a', 'g', 'm']);
    expect(groupItems([], 'flat')).toEqual([]);
  });
});

describe('usage map', () => {
  it('markUsed updates and caps to the newest entries', () => {
    let u: Record<string, number> = {};
    u = markUsed(u, 'a', 1, 2);
    u = markUsed(u, 'b', 2, 2);
    u = markUsed(u, 'c', 3, 2);
    expect(u).toEqual({ c: 3, b: 2 });
    expect(markUsed(u, 'b', 9, 2)).toEqual({ b: 9, c: 3 });
  });
  it('parseUsed tolerates corrupt storage', () => {
    expect(parseUsed(null)).toEqual({});
    expect(parseUsed('not json')).toEqual({});
    expect(parseUsed('[1,2]')).toEqual({});
    expect(parseUsed('{"a":5,"b":"x","c":null}')).toEqual({ a: 5 });
  });
});

describe('this-site group (extension popup)', () => {
  const meta = (id: string, title: string, favorite = false): ItemMeta => ({ id, type: 'login', title, vaultId: 'v', tags: [], favorite, archived: false, trashed: false, createdAt: 0, updatedAt: 0 });
  it('puts the current site logins first and not again below', () => {
    const items = [meta('a', 'Amazon'), meta('g', 'GitHub'), meta('g2', 'GitHub work', true), meta('z', 'Zoom')];
    const groups = groupItems(items, 'alpha', new Set(['g', 'g2']));
    expect(groups.map((g) => [g.key, g.items.map((i) => i.id)])).toEqual([['site', ['g', 'g2']], ['A', ['a']], ['Z', ['z']]]);
    expect(groupItems(items, 'alpha', new Set())[0]!.key).toBe('fav');
    expect(groupItems(items, 'flat', new Set(['g']))[0]!.key).toBe('all');
  });
  it('takes the origin only from http(s) tabs', () => {
    expect(httpOrigin('https://github.com/login?x=1')).toBe('https://github.com');
    expect(httpOrigin('http://localhost:3000/a')).toBe('http://localhost:3000');
    for (const u of ['chrome://newtab/', 'chrome-extension://abc/popup.html', 'file:///C:/x.html', 'about:blank', 'not a url', undefined]) expect(httpOrigin(u)).toBeNull();
  });
});

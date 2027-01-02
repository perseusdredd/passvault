// @vitest-environment node
import { describe, it, expect } from 'vitest';
import type { VaultItem } from '@core/models/item';
import { findDuplicates, mergeItems } from './duplicates';

function login(id: string, user: string, pw: string, href: string, over: Partial<VaultItem> = {}): VaultItem {
  return {
    id, type: 'login', title: `T ${id}`, vaultId: 'v', tags: [], favorite: false, archived: false,
    trashed: false, createdAt: 10, updatedAt: 10, uris: [{ href, match: 'host' }],
    sections: [{ id: 's', fields: [
      { id: 'username', label: 'Username', kind: 'text', value: user },
      { id: 'password', label: 'Password', kind: 'password', value: pw, concealed: true },
    ] }],
    ...over,
  };
}

describe('findDuplicates', () => {
  it('groups logins by registrable domain + username, newest first', () => {
    const g = findDuplicates([
      login('a', 'Me@x.com', 'p1', 'https://www.example.com/login', { updatedAt: 1 }),
      login('b', 'me@x.com ', 'p2', 'https://accounts.example.com', { updatedAt: 5 }),
      login('c', 'other', 'p1', 'https://example.com'),
      login('d', 'me@x.com', 'p1', 'https://example.org'),
      login('e', 'me@x.com', 'p1', 'https://a.github.io'),
      login('f', 'me@x.com', 'p1', 'https://b.github.io'), // private suffix: different site
      login('t', 'me@x.com', 'p1', 'https://example.com', { trashed: true }),
      { ...login('n', 'me@x.com', 'p1', 'https://example.com'), type: 'password' },
    ]);
    expect(g).toEqual([{ groupId: 'dup-1', itemIds: ['b', 'a'], domain: 'example.com', username: 'me@x.com' }]);
  });

  it('without a username requires the same password; skips items without a URL', () => {
    const g = findDuplicates([
      login('a', '', 'same', 'https://x.com'),
      login('b', '', 'same', 'https://x.com/other'),
      login('c', '', 'diff', 'https://x.com'),
      login('d', 'u', 'p', 'not a url'),
      login('e', 'u', 'p', ''),
    ]);
    expect(g.map((x) => x.itemIds.slice().sort())).toEqual([['a', 'b']]);
    expect(JSON.stringify(g)).not.toContain('same');
  });
});

describe('mergeItems', () => {
  it('keeps the base values and folds in everything else', () => {
    const keep = login('k', 'me', 'new-pw', 'https://example.com', {
      tags: ['work'], notes: 'keep note', totp: 'otpauth://totp/k?secret=AAA', updatedAt: 9, createdAt: 5,
      attachments: [{ id: 'att1', name: 'a.txt', mime: 'text/plain', size: 1, dataB64: 'YQ==' }],
    });
    const dup = login('d', 'me', 'old-pw', 'https://login.example.com', {
      title: 'Old one', tags: ['work', 'home'], favorite: true, notes: 'dup note', createdAt: 2,
      totp: 'otpauth://totp/d?secret=BBB',
      attachments: [{ id: 'att2', name: 'b.txt', mime: 'text/plain', size: 1, dataB64: 'Yg==' }],
    });
    dup.sections[0]!.fields.push({ id: 'pin', label: 'PIN', kind: 'text', value: '1234', concealed: true });
    const m = mergeItems(keep, [dup], 100);

    expect(m.id).toBe('k');
    expect(m.uris.map((u) => u.href)).toEqual(['https://example.com', 'https://login.example.com']);
    expect(m.tags).toEqual(['work', 'home']);
    expect(m.favorite).toBe(true);
    expect(m.createdAt).toBe(2);
    expect(m.updatedAt).toBe(100);
    expect(m.notes).toBe('keep note\n\ndup note');
    expect(m.totp).toBe('otpauth://totp/k?secret=AAA');
    expect(m.attachments!.map((a) => a.id)).toEqual(['att1', 'att2']);
    // base password stays first; conflicting values are preserved, identical ones not repeated
    expect(m.sections[0]!.fields.find((f) => f.kind === 'password')!.value).toBe('new-pw');
    const extra = m.sections[1]!;
    expect(extra.title).toBe('Merged from: Old one');
    expect(extra.fields.map((f) => [f.kind, f.value, f.concealed])).toEqual([
      ['password', 'old-pw', true], ['text', '1234', true], ['otp', 'otpauth://totp/d?secret=BBB', true],
    ]);
    expect(new Set(m.sections.flatMap((s) => s.fields.map((f) => f.id))).size)
      .toBe(m.sections.flatMap((s) => s.fields).length);
    expect(keep.uris).toHaveLength(1); // inputs are not mutated
  });

  it('adds nothing when the duplicate holds no new data, and takes a TOTP the base lacks', () => {
    const keep = login('k', 'me', 'pw', 'https://example.com');
    const dup = login('d', 'me', 'pw', 'https://EXAMPLE.com ', { totp: 'otpauth://totp/d?secret=C' });
    dup.uris[0]!.href = 'https://example.com';
    const m = mergeItems(keep, [dup], 1);
    expect(m.sections).toHaveLength(1);
    expect(m.uris).toHaveLength(1);
    expect(m.totp).toBe('otpauth://totp/d?secret=C');
    expect(m.notes).toBeUndefined();
  });
});

it('keeps the 2FA slot when the importer also stored it as a field', () => {
  const totp = 'otpauth://totp/x?secret=ABC';
  const base = { type: 'login' as const, title: 'A', vaultId: 'v', tags: [], favorite: false, archived: false, trashed: false, createdAt: 1, updatedAt: 1, uris: [] };
  const keep = { ...base, id: 'k', sections: [] };
  const other = { ...base, id: 'o', totp, sections: [{ id: 's', fields: [{ id: 'f', label: 'one-time password', kind: 'otp' as const, value: totp }] }] };
  const m = mergeItems(keep, [other], 2);
  expect(m.totp).toBe(totp);
  expect(m.sections).toEqual([]);
});

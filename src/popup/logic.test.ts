import { describe, expect, it } from 'vitest';
import type { ItemMeta } from '@core/models/item';
import {
  filterItems, unlockErrorText, groupItems, groupLetter, formatTotp, relativeTime, passwordStrength,
  totpFraction, ringOffset, secondsUntil, totpUrgent, normalizeTotpInput, newItem, withType,
  validateItem, withoutTotpTwin, prepareForSave, parseTags, fieldInputType, safeHref, hostOf, isLockedError,
  avatarHue, initialOf, sortItems, hasTotp, templateSections, typeLabel, ibanValid, EDITABLE_TYPES, groupFour, isGroupedField, editorKeyAction, parseSearch, visibleTags,
  relativeParts, strengthKey, sortHistory, formatTimestamp, shareErrorKind, validateShareLink, validateAccountId, accountShareErrorKind, normalizeInbox, shortAccountId, inboxBadge,
  ITEM_TYPE_LABELS, FIELD_KINDS, formatBytes, dataUrlToBase64, normalizeMime, safeFileName,
  attachErrorKind, validateAttachFile, ATTACH_CLIENT_MAX_BYTES,
  buildEmergencyKit,
  maskSecretKey,
  syncIndicator,
  fieldLabelKey,
  duplicateItem,
  sectionTitleKey,
} from './logic';
import { strings } from './strings';
import { fmt } from '@/lib/i18n';

function meta(over: Partial<ItemMeta> & { id: string; title: string }): ItemMeta {
  return {
    type: 'login', vaultId: 'v1', tags: [], favorite: false, archived: false, trashed: false,
    createdAt: 1, updatedAt: 1, ...over,
  };
}

const items: ItemMeta[] = [
  meta({ id: '1', title: 'GitHub', tags: ['dev'] }),
  meta({ id: '2', title: 'amazon', favorite: true }),
  meta({ id: '3', title: 'Visa Card', type: 'creditCard' }),
  meta({ id: '4', title: 'Old Site', trashed: true }),
  meta({ id: '5', title: 'Archived', archived: true }),
  meta({ id: '6', title: '1Mail', tags: ['personal', 'email'] }),
];

describe('filterItems', () => {
  it('hides trashed and archived by default', () => {
    expect(filterItems(items).map((i) => i.id)).toEqual(['1', '2', '3', '6']);
  });
  it('can include trashed/archived', () => {
    expect(filterItems(items, { includeTrashed: true, includeArchived: true })).toHaveLength(6);
  });
  it('archive filter shows only archived, never trashed', () => {
    expect(filterItems(items, { archivedOnly: true }).map((i) => i.id)).toEqual(['5']);
    const more = [...items, meta({ id: '7', title: 'Arch+trash', archived: true, trashed: true })];
    expect(filterItems(more, { archivedOnly: true }).map((i) => i.id)).toEqual(['5']);
    expect(filterItems(items, { archivedOnly: true, query: 'git' })).toEqual([]);
  });
  it('matches title case-insensitively', () => {
    expect(filterItems(items, { query: 'GITHUB' }).map((i) => i.id)).toEqual(['1']);
  });
  it('requires all tokens, searching tags and type label', () => {
    expect(filterItems(items, { query: 'dev git' }).map((i) => i.id)).toEqual(['1']);
    expect(filterItems(items, { query: 'credit' }).map((i) => i.id)).toEqual(['3']);
    expect(filterItems(items, { query: 'dev amazon' })).toEqual([]);
  });
  it('filters by type', () => {
    expect(filterItems(items, { type: 'creditCard' }).map((i) => i.id)).toEqual(['3']);
    expect(filterItems(items, { type: 'all' })).toHaveLength(4);
  });
});

describe('sort/group', () => {
  it('sorts by title ignoring case and numerically', () => {
    expect(sortItems(items).map((i) => i.title)).toEqual(['1Mail', 'amazon', 'Archived', 'GitHub', 'Old Site', 'Visa Card']);
  });
  it('sorts by updated desc', () => {
    const s = sortItems([meta({ id: 'a', title: 'A', updatedAt: 1 }), meta({ id: 'b', title: 'B', updatedAt: 9 })], 'updated');
    expect(s.map((i) => i.id)).toEqual(['b', 'a']);
  });
  it('groupLetter maps non-letters to #', () => {
    expect(groupLetter('github')).toBe('G');
    expect(groupLetter('örnek')).toBe('Ö');
    expect(groupLetter('1Mail')).toBe('#');
    expect(groupLetter('  ')).toBe('#');
  });
  it('puts favorites first and # last when grouping alphabetically', () => {
    const g = groupItems(filterItems(items), 'alpha');
    expect(g.map((x) => x.label)).toEqual(['Favorites', 'G', 'V', '#']);
    expect(g[0]?.items.map((i) => i.id)).toEqual(['2']);
  });
  it('groups by type', () => {
    const g = groupItems(filterItems(items), 'type');
    expect(g.map((x) => x.label)).toEqual(['Favorites', 'Credit Card', 'Login']);
  });
  it('none keeps a single list', () => {
    const g = groupItems(filterItems(items), 'none');
    expect(g.map((x) => x.key)).toEqual(['fav', 'all']);
    expect(groupItems([meta({ id: 'x', title: 'X' })], 'none')[0]?.label).toBe('');
    expect(groupItems([], 'alpha')).toEqual([]);
  });
});

describe('formatting', () => {
  it('formats totp codes', () => {
    expect(formatTotp('123456')).toBe('123 456');
    expect(formatTotp('12345678')).toBe('1234 5678');
    expect(formatTotp('123')).toBe('123');
  });
  it('relative time', () => {
    const now = 10_000_000_000;
    expect(relativeTime(now - 5_000, now)).toBe('just now');
    expect(relativeTime(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe('3 h ago');
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe('2 d ago');
    expect(relativeTime(now - 90 * 86_400_000, now)).toBe('3 mo ago');
    expect(relativeTime(now - 800 * 86_400_000, now)).toBe('2 y ago');
    expect(relativeTime(now + 5000, now)).toBe('just now');
  });
  it('initials, hue, labels', () => {
    expect(initialOf(' bob')).toBe('B');
    expect(initialOf('')).toBe('?');
    expect(avatarHue('x')).toBe(avatarHue('x'));
    expect(avatarHue('abc')).toBeGreaterThanOrEqual(0);
    expect(avatarHue('abc')).toBeLessThan(360);
    expect(typeLabel('secureNote')).toBe('Secure Note');
  });
  it('urls', () => {
    expect(hostOf('https://github.com/login')).toBe('github.com');
    expect(hostOf('example.org')).toBe('example.org');
    expect(safeHref('example.org')).toBe('https://example.org/');
    expect(safeHref('javascript:alert(1)')).toBeNull();
    expect(safeHref('http://a.b')).toBe('http://a.b/');
  });
});

describe('passwordStrength', () => {
  it('scores empty and trivial passwords low', () => {
    expect(passwordStrength('').label).toBe('Empty');
    expect(passwordStrength('aaaaaaaaaaaa').score).toBe(0);
    expect(passwordStrength('password123').score).toBe(0);
  });
  it('increases with length and variety', () => {
    const a = passwordStrength('abcdefgh').bits;
    const b = passwordStrength('Abcdefg1').bits;
    const c = passwordStrength('Abcdefg1!xyzQWer').bits;
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
  });
  it('rates a long random password excellent', () => {
    const s = passwordStrength('t9#Kq2!vZx8@Lm4$Rw7&');
    expect(s.score).toBe(4);
    expect(s.label).toBe('Excellent');
  });
});

describe('totp math', () => {
  it('fraction clamps', () => {
    expect(totpFraction(15)).toBe(0.5);
    expect(totpFraction(-3)).toBe(0);
    expect(totpFraction(99)).toBe(1);
    expect(totpFraction(10, 0)).toBe(0);
    expect(totpFraction(30, 60)).toBe(0.5);
  });
  it('ring offset', () => {
    const c = 2 * Math.PI * 10;
    expect(ringOffset(1, 10)).toBeCloseTo(0);
    expect(ringOffset(0, 10)).toBeCloseTo(c);
    expect(ringOffset(0.5, 10)).toBeCloseTo(c / 2);
    expect(ringOffset(2, 10)).toBeCloseTo(0);
  });
  it('secondsUntil rounds up and never negative', () => {
    expect(secondsUntil(10_000, 9_001)).toBe(1);
    expect(secondsUntil(10_000, 7_000)).toBe(3);
    expect(secondsUntil(10_000, 12_000)).toBe(0);
  });
  it('urgent threshold', () => {
    expect(totpUrgent(5)).toBe(true);
    expect(totpUrgent(6)).toBe(false);
  });
  it('normalizes input', () => {
    expect(normalizeTotpInput('')).toBeNull();
    expect(normalizeTotpInput('otpauth://totp/x?secret=ABC')).toBe('otpauth://totp/x?secret=ABC');
    expect(normalizeTotpInput('jbsw y3dp ehpk 3pxp')).toBe('otpauth://totp/PassVault?secret=JBSWY3DPEHPK3PXP');
    expect(normalizeTotpInput('not a secret!')).toBeNull();
    expect(normalizeTotpInput('SHORT')).toBeNull();
  });
});

describe('editor logic', () => {
  it('templates per type', () => {
    expect(templateSections('login')[0]?.fields.map((f) => f.id)).toEqual(['username', 'password']);
    expect(templateSections('secureNote')).toEqual([]);
    const card = templateSections('creditCard')[0]?.fields ?? [];
    expect(card.find((f) => f.id === 'number')?.concealed).toBe(true);
    expect(card.find((f) => f.id === 'cardholder')?.concealed).toBeUndefined();
    const bank = templateSections('bankAccount')[0]?.fields ?? [];
    expect(bank.map((f) => f.id)).toEqual(['bankName', 'holder', 'iban', 'swift', 'pin']);
    expect(bank.find((f) => f.id === 'pin')?.concealed).toBe(true);
    expect(EDITABLE_TYPES).toContain('bankAccount');
  });
  it('groups card numbers and IBANs by four for display', () => {
    expect(groupFour('4111111111114242')).toBe('4111 1111 1111 4242');
    expect(groupFour('tr33 0006 1005 1978 6457 8413 26')).toBe('TR33 0006 1005 1978 6457 8413 26');
    expect(groupFour('378282246310005')).toBe('3782 8224 6310 005');
    expect(groupFour('1234')).toBe('1234'); // too short: unchanged
    expect(groupFour('12-34-56-78-90')).toBe('12-34-56-78-90'); // not plain alphanumerics: unchanged
    expect(isGroupedField('creditCard', { id: 'number', label: 'Card number' })).toBe(true);
    expect(isGroupedField('creditCard', { id: 'cvv', label: 'Security code' })).toBe(false);
    expect(isGroupedField('login', { id: 'number', label: 'Number' })).toBe(false);
    expect(isGroupedField('bankAccount', { id: 'iban', label: 'IBAN' })).toBe(true);
    expect(isGroupedField('secureNote', { id: 'x', label: 'iban' })).toBe(true);
  });
  it('editor keys: Ctrl+S saves, Esc leaves (twice when there are changes)', () => {
    expect(editorKeyAction({ key: 's', ctrlKey: true }, true, false)).toBe('save');
    expect(editorKeyAction({ key: 'S', metaKey: true }, false, false)).toBe('save');
    expect(editorKeyAction({ key: 's', ctrlKey: true, shiftKey: true }, true, false)).toBeNull();
    expect(editorKeyAction({ key: 's' }, true, false)).toBeNull();
    expect(editorKeyAction({ key: 'Escape' }, false, false)).toBe('cancel');
    expect(editorKeyAction({ key: 'Escape' }, true, false)).toBe('arm');
    expect(editorKeyAction({ key: 'Escape' }, true, true)).toBe('cancel');
    expect(editorKeyAction({ key: 'Escape', ctrlKey: true }, false, false)).toBeNull();
  });
  it('tag chips collapse to the most used, keeping the active one', () => {
    const tagged = (id: string, tags: string[]) => meta({ id, title: id, tags });
    const many = [tagged('1', ['a', 'b', 'c']), tagged('2', ['a', 'b', 'd']), tagged('3', ['a', 'e', 'f']), tagged('4', ['g', 'h', 'z'])];
    // counts: a3 b2, then c d e f g h z once each
    expect(visibleTags(many, null, false, 3)).toEqual({ shown: ['a', 'b', 'c'], hidden: 6 });
    expect(visibleTags(many, 'z', false, 3)).toEqual({ shown: ['a', 'b', 'c', 'z'], hidden: 5 });
    expect(visibleTags(many, null, true, 3).shown).toHaveLength(9);
    expect(visibleTags(many.slice(0, 1), null, false, 3)).toEqual({ shown: ['a', 'b', 'c'], hidden: 0 });
    expect(visibleTags([tagged('x', ['p', 'q', 'r', 's'])], null, false, 3).hidden).toBe(0); // never hide just one
  });
  it('search filter tokens', () => {
    expect(parseSearch('github')).toEqual({ text: 'github' });
    expect(parseSearch('  tag:İŞ  git  type:Kart is:fav ')).toEqual({ text: 'git', tag: 'iş', type: 'creditCard', fav: true });
    expect(parseSearch('type:banka is:arch')).toEqual({ text: '', type: 'bankAccount', archived: true });
    expect(parseSearch('tag:#dev')).toEqual({ text: '', tag: 'dev' });
    expect(parseSearch('type:spaceship is:weird a')).toEqual({ text: 'type:spaceship is:weird a' }); // unknown filters stay text
    expect(parseSearch('')).toEqual({ text: '' });
    expect(parseSearch('has:2fa git')).toEqual({ text: 'git', otp: true });
    const metas = [meta({ id: 'a', title: 'A', otp: true }), meta({ id: 'b', title: 'B' })];
    expect(filterItems(metas, { otpOnly: true }).map((i) => i.id)).toEqual(['a']);
  });
  it('checks IBANs with mod 97 (spaces and case ignored)', () => {
    expect(ibanValid('TR33 0006 1005 1978 6457 8413 26')).toBe(true);
    expect(ibanValid('de89370400440532013000')).toBe(true);
    expect(ibanValid('GB82 WEST 1234 5698 7654 32')).toBe(true);
    expect(ibanValid('TR33 0006 1005 1978 6457 8413 27')).toBe(false); // one digit off
    expect(ibanValid('DE89370400440532013001')).toBe(false);
    expect(ibanValid('TR3300061005197864578413')).toBe(false); // TR must be 26 chars
    expect(ibanValid('1234')).toBe(false);
    expect(ibanValid('')).toBe(false);
  });
  it('another type keeps what was typed, added fields too', () => {
    const it0 = newItem('login', 'v1', 'id1', 42);
    it0.title = 'Bank';
    it0.sections[0]!.fields[0]!.value = 'ada';
    it0.sections[0]!.fields.push({ id: 'x9', label: 'Branch', kind: 'text', value: '12' });
    const values = (i: typeof it0) => i.sections.flatMap((s) => s.fields).filter((f) => f.value).map((f) => f.value);
    const note = withType(it0, 'secureNote');
    expect([note.title, values(note)]).toEqual(['Bank', ['12']]);
    const card = withType(it0, 'creditCard');
    expect(values(card)).toEqual(['12']);
    expect(values(withType(card, 'login'))).toEqual(['12']);
    expect(card.sections.flatMap((s) => s.fields).filter((f) => f.id === 'password')).toEqual([]);
  });
  it('newItem is blank and valid-shaped', () => {
    const it = newItem('login', 'v1', 'id1', 42);
    expect(it).toMatchObject({ id: 'id1', type: 'login', vaultId: 'v1', createdAt: 42, trashed: false });
    expect(it.sections).toHaveLength(1);
  });
  it('validates title, labels, uris, totp', () => {
    const it = newItem('login', 'v1', 'id1', 1);
    expect(validateItem(it).errors.title).toBeDefined();
    it.title = 'x';
    expect(validateItem(it).ok).toBe(true);
    it.uris = [{ href: 'javascript:1', match: 'host' }];
    expect(validateItem(it).errors.uri).toBeDefined();
    // an address the item came with does not block saving; a pattern only has to be one
    const app = { href: 'androidapp://com.spotify.music', match: 'host' as const };
    it.uris = [app, { href: '^https://.*\\.x\\.com', match: 'regex' }];
    expect(validateItem(it, '', [app]).ok).toBe(true);
    expect(validateItem(it, '').ok).toBe(false);
    it.uris = [{ href: '(', match: 'regex' }];
    expect(validateItem(it).ok).toBe(false);
    it.uris = [];
    expect(validateItem(it, 'bad!').errors.totp).toBeDefined();
    expect(validateItem(it, 'JBSWY3DPEHPK3PXP').ok).toBe(true);
    const f = it.sections[0]?.fields[0];
    if (f) f.label = ' ';
    expect(validateItem(it).errors['label:username']).toBeDefined();
  });
  it('the editor hides the second copy of the 2FA secret that older imports made, and nothing else', () => {
    const otp = (id: string, value: string) => ({ id, label: 'otp', kind: 'otp' as const, value });
    const it = { ...newItem('login', 'v1', 'id1', 1), totp: 'AAAA', sections: [{ id: 's', fields: [otp('a', 'AAAA'), otp('b', 'BBBB')] }] };
    expect(withoutTotpTwin(it).sections[0]!.fields.map((f) => f.id)).toEqual(['b']);
    expect(withoutTotpTwin({ ...it, totp: undefined }).sections[0]!.fields).toHaveLength(2);
  });
  it('prepareForSave trims, drops empty uris, sets totp and updatedAt', () => {
    const it = newItem('login', 'v1', 'id1', 1);
    it.title = '  Site ';
    it.uris = [{ href: ' ', match: 'host' }, { href: ' a.com ', match: 'host' }];
    it.tags = ['a', ' a ', ''];
    const out = prepareForSave(it, 'JBSWY3DPEHPK3PXP', 99);
    expect(out.title).toBe('Site');
    expect(out.uris).toEqual([{ href: 'a.com', match: 'host' }]);
    expect(out.tags).toEqual(['a']);
    expect(out.updatedAt).toBe(99);
    expect(out.totp).toContain('secret=JBSWY3DPEHPK3PXP');
    expect(prepareForSave({ ...out, totp: 'x' }, '', 100).totp).toBeUndefined();
    expect(hasTotp(out)).toBe(true);
    expect(hasTotp(it)).toBe(false);
  });
  it('parseTags dedupes and lowercases', () => {
    expect(parseTags('Work, work ,, Home')).toEqual(['work', 'home']);
  });
  it('input types', () => {
    expect(fieldInputType('text', true)).toBe('password');
    expect(fieldInputType('email')).toBe('email');
    expect(fieldInputType('phone')).toBe('tel');
    expect(fieldInputType('monthYear')).toBe('text');
  });
  it('detects lock errors', () => {
    expect(isLockedError('Vault is locked')).toBe(true);
    expect(isLockedError('boom')).toBe(false);
  });
});

describe('relativeParts', () => {
  it('buckets ages and agrees with relativeTime', () => {
    const now = 10_000_000_000;
    expect(relativeParts(now - 5_000, now)).toEqual({ unit: 'now', n: 0 });
    expect(relativeParts(now - 5 * 60_000, now)).toEqual({ unit: 'min', n: 5 });
    expect(relativeParts(now - 3 * 3_600_000, now)).toEqual({ unit: 'h', n: 3 });
    expect(relativeParts(now - 2 * 86_400_000, now)).toEqual({ unit: 'd', n: 2 });
    expect(relativeParts(now + 5000, now).unit).toBe('now');
    expect(relativeTime(now - 5 * 60_000, now)).toBe('5 min ago');
  });
});

describe('strengthKey', () => {
  it('maps labels to dictionary keys', () => {
    expect(strengthKey('Very weak')).toBe('veryWeak');
    expect(strengthKey('Excellent')).toBe('excellent');
    for (const l of ['Empty', 'Very weak', 'Weak', 'Fair', 'Strong', 'Excellent'] as const) {
      expect(`strength.${strengthKey(l)}` in strings).toBe(true);
    }
  });
});

describe('sortHistory', () => {
  it('sorts newest first, marks newest, drops bad rows', () => {
    const r = sortHistory([{ at: 1, index: 0 }, { at: 3, index: 2 }, { at: NaN, index: 1 }, { at: 2, index: -1 }, { at: 2, index: 1 }]);
    expect(r.map((x) => x.index)).toEqual([2, 1, 0]);
    expect(r[0]?.newest).toBe(true);
    expect(r[1]?.newest).toBe(false);
  });
  it('handles empty/undefined', () => {
    expect(sortHistory(undefined)).toEqual([]);
    expect(sortHistory([])).toEqual([]);
  });
});

describe('formatTimestamp', () => {
  it('formats in both locales', () => {
    const at = Date.UTC(2026, 10, 19, 14, 5);
    expect(formatTimestamp(at, 'en', 'UTC')).toMatch(/19\/11\/2026.*14:05/);
    expect(formatTimestamp(at, 'tr', 'UTC')).toMatch(/19\.11\.2026.*14:05/);
  });
});

describe('share helpers', () => {
  it('classifies errors', () => {
    expect(shareErrorKind('no-server')).toBe('noServer');
    expect(shareErrorKind('Vault is locked')).toBe('locked');
    expect(shareErrorKind('boom')).toBe('generic');
    expect(shareErrorKind(undefined)).toBe('generic');
  });
  it('validates share links', () => {
    expect(validateShareLink('https://example.com/s/abc#key')).toBe('https://example.com/s/abc#key');
    expect(validateShareLink('http://localhost:8787/s/a')).toBe('http://localhost:8787/s/a');
    expect(validateShareLink('http://example.com/s/a')).toBeNull();
    expect(validateShareLink('javascript:alert(1)')).toBeNull();
    expect(validateShareLink('https://exa mple.com')).toBeNull();
    expect(validateShareLink('')).toBeNull();
    expect(validateShareLink(undefined)).toBeNull();
  });
});

describe('validateItem codes', () => {
  it('exposes locale-neutral codes', () => {
    const it = newItem('login', 'v', 'i', 1);
    const v = validateItem({ ...it, title: ' ' }, 'not a secret!!');
    expect(v.codes.title).toBe('title');
    expect(v.codes.totp).toBe('totp');
    expect(Object.keys(v.codes).sort()).toEqual(Object.keys(v.errors).sort());
  });
});

describe('popup strings dictionary', () => {
  it('has non-empty tr and en for every key', () => {
    for (const [k, v] of Object.entries(strings)) {
      expect(v.tr.trim(), k).not.toBe('');
      expect(v.en.trim(), k).not.toBe('');
    }
  });
  it('covers every item type, field kind, and validation code', () => {
    for (const t of Object.keys(ITEM_TYPE_LABELS)) expect(`type.${t}` in strings).toBe(true);
    for (const k of FIELD_KINDS) expect(`kind.${k.kind}` in strings).toBe(true);
    for (const c of ['title', 'fieldName', 'uri', 'totp']) expect(`val.${c}` in strings).toBe(true);
  });
  it('keeps placeholders identical across languages', () => {
    for (const [k, v] of Object.entries(strings)) {
      const ph = (x: string) => (x.match(/\{\w+\}/g) ?? []).sort().join(',');
      expect(ph(v.tr), k).toBe(ph(v.en));
    }
  });
  it('interpolates', () => {
    expect(fmt(strings['time.min'].en, { n: 5 })).toBe('5 min ago');
  });
});

describe('attachments helpers', () => {
  it('formats bytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(-1)).toBe('0 B');
    expect(formatBytes(NaN)).toBe('0 B');
  });
  it('extracts base64 from data URLs', () => {
    expect(dataUrlToBase64('data:text/plain;base64,aGk=')).toBe('aGk=');
    expect(dataUrlToBase64('data:;base64,')).toBe('');
    expect(dataUrlToBase64('garbage')).toBe('');
  });
  it('normalizes mime', () => {
    expect(normalizeMime('Image/PNG')).toBe('image/png');
    expect(normalizeMime('')).toBe('application/octet-stream');
    expect(normalizeMime(undefined)).toBe('application/octet-stream');
    expect(normalizeMime('bad mime')).toBe('application/octet-stream');
  });
  it('sanitizes file names', () => {
    expect(safeFileName('a/b:c.txt')).toBe('a_b_c.txt');
    expect(safeFileName('..')).toBe('attachment');
    expect(safeFileName('  ')).toBe('attachment');
    expect(safeFileName('x'.repeat(300)).length).toBe(200);
  });
  it('classifies attach errors', () => {
    expect(attachErrorKind('too-large')).toBe('tooLarge');
    expect(attachErrorKind('Vault is locked')).toBe('locked');
    expect(attachErrorKind('boom')).toBe('other');
    expect(attachErrorKind(undefined)).toBe('other');
  });
  it('validates picked file size', () => {
    expect(validateAttachFile(0)).toBe('empty');
    expect(validateAttachFile(10)).toBeNull();
    expect(validateAttachFile(ATTACH_CLIENT_MAX_BYTES + 1)).toBe('tooLarge');
  });
});

describe('account share helpers', () => {
  it('validates account ids', () => {
    expect(validateAccountId('  acc_1234  ')).toBe('acc_1234');
    expect(validateAccountId('ab')).toBeNull();
    expect(validateAccountId('has space')).toBeNull();
    expect(validateAccountId('')).toBeNull();
    expect(validateAccountId(5)).toBeNull();
  });
  it('classifies errors', () => {
    expect(accountShareErrorKind('no-recipient')).toBe('noRecipient');
    expect(accountShareErrorKind('no-server')).toBe('noServer');
    expect(accountShareErrorKind('Vault is locked')).toBe('locked');
    expect(accountShareErrorKind('x')).toBe('generic');
  });
  it('normalizes inbox', () => {
    expect(normalizeInbox(null)).toEqual([]);
    expect(normalizeInbox([{ id: 'a', from: 'f', title: ' T ' }, { id: '' }, null, { id: 'b' }]))
      .toEqual([{ id: 'a', from: 'f', title: 'T' }, { id: 'b', from: '', title: '' }]);
  });
  it('shortens ids and badges', () => {
    expect(shortAccountId('short')).toBe('short');
    expect(shortAccountId('abcdefghijklmnopqrstuvwxyz', 11)).toBe('abcde…vwxyz');
    expect(inboxBadge(0)).toBe('');
    expect(inboxBadge(3)).toBe('3');
    expect(inboxBadge(25)).toBe('9+');
  });
});

describe('duplicateItem', () => {
  it('copies content under a new title without id, history, attachments or flags', () => {
    const src = {
      id: 'x', type: 'login', title: 'GitHub', vaultId: 'v', tags: ['work'], favorite: true, archived: false, trashed: false, createdAt: 5, updatedAt: 9,
      uris: [{ href: 'https://github.com', match: 'domain' }], notes: 'n', totp: 'otpauth://totp/x?secret=ABC',
      sections: [{ id: 's', fields: [{ id: 'p', label: 'Password', kind: 'password', value: 'pw', concealed: true }] }],
      history: [{ at: 1, snapshot: {} }], attachments: [{ id: 'a', name: 'f', mime: 'x', size: 1 }],
    } as unknown as Parameters<typeof duplicateItem>[0];
    const c = duplicateItem(src, '(kopya)');
    expect(c).toMatchObject({ id: '', title: 'GitHub (kopya)', favorite: false, trashed: false, createdAt: 0, updatedAt: 0, tags: ['work'], notes: 'n', totp: src.totp });
    expect(c.sections[0]!.fields[0]!.value).toBe('pw');
    expect('history' in c || 'attachments' in c).toBe(false);
    c.sections[0]!.fields[0]!.value = 'changed';
    expect(src.sections[0]!.fields[0]!.value).toBe('pw'); // deep copy
  });
});

describe('field label translation', () => {
  it('knows the template and importer labels, case- and space-insensitive', () => {
    expect(fieldLabelKey('username')).toBe('flabel.username');
    expect(fieldLabelKey(' Username ')).toBe('flabel.username');
    expect(fieldLabelKey('one-time password')).toBe('flabel.otp');
    expect(fieldLabelKey('verification number')).toBe('flabel.cvv');
    expect(fieldLabelKey('My custom field')).toBeNull();
    expect(sectionTitleKey('Login')).toBe('flabel.loginSection');
    expect(sectionTitleKey('Work')).toBeNull();
  });
  it('covers every label the editor templates create, and every key exists', async () => {
    const { strings } = await import('./strings');
    for (const type of ['login', 'password', 'creditCard', 'identity', 'bankAccount'] as const) {
      for (const f of templateSections(type).flatMap((s) => s.fields)) {
        if (['PIN', 'IBAN', 'SWIFT / BIC'].includes(f.label)) continue; // same in both languages
        const k = fieldLabelKey(f.label);
        expect(k, f.label).not.toBeNull();
        expect(strings[k as keyof typeof strings], k!).toBeDefined();
      }
    }
  });
});

describe('syncIndicator', () => {
  const on = { enabled: true, configured: true };
  it('maps sync status to what the list shows', () => {
    expect(syncIndicator(null, null)).toEqual({ kind: 'off' });
    expect(syncIndicator({ enabled: false, configured: false }, null)).toEqual({ kind: 'off' });
    expect(syncIndicator({ enabled: false, configured: true }, 'a@b.c')).toEqual({ kind: 'disabled' });
    expect(syncIndicator({ ...on }, null)).toEqual({ kind: 'ok', lastSyncAt: null });
    expect(syncIndicator({ ...on, lastSyncAt: 5 }, null)).toEqual({ kind: 'ok', lastSyncAt: 5 });
    expect(syncIndicator({ ...on, lastSyncAt: 5, lastError: 'sync error' }, null)).toEqual({ kind: 'error' });
    expect(syncIndicator({ ...on, lastError: 'pull failed (500)' }, null)).toEqual({ kind: 'error' });
  });
  it('asks to sign in again on 401 or after signing out of sync', () => {
    expect(syncIndicator({ ...on, lastError: 'pull failed (401)' }, 'a@b.c')).toEqual({ kind: 'relogin', signedOut: false });
    expect(syncIndicator({ enabled: false, configured: false }, 'a@b.c')).toEqual({ kind: 'relogin', signedOut: true });
    expect(syncIndicator({ ...on, lastError: 'pull failed (4011)' }, null)).toEqual({ kind: 'error' });
  });
});

describe('maskSecretKey', () => {
  it('hides every character and the length', () => {
    const m = maskSecretKey('J5UZJzB-SICrAJYoci97FTVYSzk');
    expect(m).toMatch(/^•+$/);
    expect(maskSecretKey('A3-AB')).toBe(m);
    expect(maskSecretKey('')).toBe('');
  });
});

describe('buildEmergencyKit', () => {
  it('contains key, account id, date and master-password blank', () => {
    const k = buildEmergencyKit('A3-ABCDEF-123456', 'acct-1', '2026-11-20');
    expect(k).toContain('Secret Key: A3-ABCDEF-123456');
    expect(k).toContain('Account ID: acct-1');
    expect(k).toContain('2026-11-20');
    expect(k).toContain('Master password: ____');
  });
  it('handles null/undefined accountId', () => {
    expect(buildEmergencyKit('K', null, 'd')).not.toContain('Account ID');
    expect(buildEmergencyKit('K', undefined, 'd')).toContain('Secret Key: K');
  });
});

describe('tags and lock screen text', () => {
  it('a tag matches however its case or Turkish i was typed', () => {
    expect(parseTags('İş, IT')).toEqual(['iş', 'it']);
    const m = { id: 'a', type: 'login', title: 'x', vaultId: 'v', tags: ['Iş', 'dev'], favorite: false, archived: false, trashed: false, createdAt: 0, updatedAt: 0 } as const;
    expect(filterItems([{ ...m, tags: [...m.tags] }], { tag: 'iş' })).toHaveLength(1);
  });
  it('never shows the raw unlock error codes', () => {
    const tr = (k: string, v?: Record<string, string | number>) => `${k}${v ? `:${v.n}` : ''}`;
    expect(unlockErrorText('throttled:900', tr)).toBe('unlock.wait:900');
    expect(unlockErrorText('Incorrect master password', tr)).toBe('unlock.wrong');
  });
});

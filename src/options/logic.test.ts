import { describe, it, expect } from 'vitest';
import { DEFAULT_SETTINGS } from '@core/models/settings';
import {
  clampAutoLock, clampPoll, clampClipboard, isValidHttpUrl, diff, formReducer,
  initialFormState, sanitize, validateSync, formatMinutes, formatSeconds, isEmptyPatch,
  validateSyncForm, hasErrors, formatLinkKit, normalizeSyncInput, formatLastSync, syncErrorText,
  guessGenericMapping, parseImport, parseImportFile, parseEncryptedImport, previewItems, exportFileMeta, label, typeCountsText,
  validateChangePassword, passwordStrength, classifyChangePw, tagCounts,
} from './logic';

describe('clamps', () => {
  it('autoLock >= 0', () => {
    expect(clampAutoLock(-5)).toBe(0);
    expect(clampAutoLock(7.9)).toBe(7);
    expect(clampAutoLock('abc')).toBe(DEFAULT_SETTINGS.autoLockMinutes);
  });
  it('poll >= 15', () => {
    expect(clampPoll(3)).toBe(15);
    expect(clampPoll(120)).toBe(120);
    expect(clampPoll(NaN)).toBe(DEFAULT_SETTINGS.sync.pollSeconds);
  });
  it('clipboard >= 0', () => expect(clampClipboard(-1)).toBe(0));
});

describe('isValidHttpUrl', () => {
  it('accepts http(s)', () => {
    expect(isValidHttpUrl('https://sync.example.com')).toBe(true);
    expect(isValidHttpUrl(' http://localhost:8080/x ')).toBe(true);
  });
  it('rejects others', () => {
    for (const u of ['', 'ftp://a.b', 'javascript:alert(1)', 'not a url', undefined, 'https://'])
      expect(isValidHttpUrl(u)).toBe(false);
  });
});

describe('reducer + diff', () => {
  const loaded = formReducer(initialFormState, { type: 'load', settings: DEFAULT_SETTINGS });
  it('sanitizes on set', () => {
    const s = formReducer(loaded, { type: 'set', patch: { autoLockMinutes: -3 } });
    expect(s.settings.autoLockMinutes).toBe(0);
  });
  it('sanitizes sync poll', () => {
    const s = formReducer(loaded, { type: 'setSync', patch: { pollSeconds: 1 } });
    expect(s.settings.sync.pollSeconds).toBe(15);
  });
  it('diff is empty for equal', () => {
    expect(isEmptyPatch(diff(loaded.settings, { ...loaded.settings }))).toBe(true);
  });
  it('diff has only changed keys', () => {
    const next = sanitize({ ...loaded.settings, theme: 'dark' });
    expect(diff(loaded.settings, next)).toEqual({ theme: 'dark' });
  });
  it('a changed poll time leaves the rest of sync alone', () => {
    const s = formReducer(loaded, { type: 'setSync', patch: { pollSeconds: 120 } });
    expect(diff(loaded.settings, s.settings)).toEqual({ sync: { pollSeconds: 120 } });
  });
  it('diff carries only the changed part of sync', () => {
    const s = formReducer(loaded, { type: 'setSync', patch: { enabled: true } });
    expect(diff(loaded.settings, s.settings)).toEqual({ sync: { enabled: true } });
  });
  it('blank serverUrl removed', () => {
    const s = formReducer(loaded, { type: 'setSync', patch: { serverUrl: '  ' } });
    expect(s.settings.sync.serverUrl).toBeUndefined();
  });
});

describe('validateSync / format', () => {
  it('requires url when enabled', () => {
    expect(validateSync({ enabled: true, pollSeconds: 60 })).toBe('urlInvalid');
    expect(validateSync({ enabled: false, pollSeconds: 60 })).toBeNull();
    expect(validateSync({ enabled: true, serverUrl: 'https://x.io', pollSeconds: 60 })).toBeNull();
  });
  it('formatMinutes', () => {
    expect(formatMinutes('en', 0)).toBe('Never');
    expect(formatMinutes('en', 90)).toBe('1 h 30 min');
  });
  it('formatSeconds', () => {
    expect(formatSeconds('tr', 0)).toBe('Hiçbir zaman');
    expect(formatSeconds('tr', 45)).toBe('45 sn');
    expect(formatSeconds('tr', 120)).toBe('2 dk');
    expect(formatSeconds('tr', 90)).toBe('1 dk 30 sn');
    expect(formatSeconds('en', 30)).toBe('30 s');
    expect(formatSeconds('en', NaN)).toBe('Never');
  });
});

describe('sync form', () => {
  it('register needs only a valid url', () => {
    expect(validateSyncForm('register', { serverUrl: 'https://s.io' })).toEqual({});
    expect(validateSyncForm('register', { serverUrl: 'nope' })).toEqual({ serverUrl: 'urlInvalid' });
  });
  it('link needs url, account and token', () => {
    const e = validateSyncForm('link', { serverUrl: '', accountId: ' ', token: '' });
    expect(e).toEqual({ serverUrl: 'urlInvalid', accountId: 'required', token: 'required' });
    expect(hasErrors(e)).toBe(true);
    expect(hasErrors(validateSyncForm('link', { serverUrl: 'http://a.b', accountId: 'x', token: 'y' }))).toBe(false);
  });
  it('normalizes and formats the link kit', () => {
    expect(normalizeSyncInput({ serverUrl: ' https://a.b ', accountId: ' id ', token: ' t ' }))
      .toEqual({ serverUrl: 'https://a.b', accountId: 'id', token: 't' });
    expect(formatLinkKit({ serverUrl: 'https://a.b', accountId: 'acc', token: 'tok' }))
      .toBe(['Server: https://a.b', 'Account ID: acc', 'Token: tok'].join(String.fromCharCode(10)));
  });
  it('sync errors are shown in words', () => {
    expect(syncErrorText('en', undefined)).toBe('');
    expect(syncErrorText('en', 'network')).toBe('could not reach the server');
    expect(syncErrorText('en', 'pull failed (502)')).toBe('the server has a problem');
    expect(syncErrorText('en', 'account key changed (401)')).toBe('this device was signed out, sign in again');
    expect(syncErrorText('en', 'sync conflict persisted after retry (409)')).toBe('sync conflict persisted after retry (409)');
  });
  it('formatLastSync', () => {
    expect(formatLastSync('en', undefined)).toBe(label('en', 'never'));
    expect(formatLastSync('tr', 0)).toBe(label('tr', 'never'));
    expect(formatLastSync('en', Date.UTC(2026, 0, 2))).not.toBe(label('en', 'never'));
  });
});

describe('import mapping', () => {
  it('rejects .1pux and zip content', () => {
    expect(parseImport('x', 'a.1pux')).toEqual({ ok: false, error: 'pux1Zip' });
    expect(parseImport('PK', 'a.json')).toEqual({ ok: false, error: 'pux1Zip' });
  });
  it('parses chrome csv', () => {
    const r = parseImport(['name,url,username,password', 'Site,https://a.com,bob,pw', ''].join(String.fromCharCode(10)), 'p.csv');
    expect(r.ok && r.format).toBe('chrome');
    expect(r.ok && r.items.length).toBe(1);
    if (r.ok) {
      const p = previewItems(r.format, r.items);
      expect(p.count).toBe(1);
      expect(p.titles).toEqual(['Site']);
    }
  });
  it('parses generic csv via header guess', () => {
    const r = parseImport(['title,login,pass,website', 'A,u,p,https://x.io', ''].join(String.fromCharCode(10)), 'g.csv');
    expect(r.ok && r.format).toBe('generic');
    expect(r.ok && r.items.length).toBe(1);
  });
  it('our own CSV export imports back with the extra fields in notes', async () => {
    const { exportCsv } = await import('@core/portability');
    const card = { id: 'c', vaultId: 'v', type: 'creditCard', title: 'Visa', tags: [], favorite: false, archived: false, trashed: false,
      createdAt: 1, updatedAt: 1, uris: [], notes: '', sections: [{ id: 'main', fields: [{ id: 'number', label: 'Card number', kind: 'number', value: '4111111111114242' }] }] };
    const r = parseImport(exportCsv([card as never]), 'passvault.csv');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.items[0]?.notes).toContain('Card number: 4111111111114242');
  });
  it('preview counts items per type, most first', () => {
    const mk = (type: string, title = 'x') => ({ id: title, vaultId: 'v', type, title, tags: [], favorite: false, archived: false, trashed: false, createdAt: 0, updatedAt: 0, uris: [], sections: [] }) as never;
    const p = previewItems('generic', [mk('login'), mk('creditCard'), mk('login'), mk('secureNote'), mk('login'), mk('wirelessRouter'), mk('ssn')]);
    expect(p.byType).toEqual([['login', 3], ['creditCard', 1], ['secureNote', 1], ['ssn', 1], ['wirelessRouter', 1]]);
    expect(typeCountsText('tr', p.byType)).toBe('3 giriş · 1 kart · 1 not · 2 diğer');
    expect(typeCountsText('en', [['bankAccount', 2]])).toBe('2 bank account(s)');
  });
  it('parses bitwarden json', () => {
    const json = JSON.stringify({ items: [{ type: 1, name: 'BW', login: { username: 'u', password: 'p', uris: [{ uri: 'https://b.w' }] } }] });
    const r = parseImport(json, 'bw.json');
    expect(r.ok && r.format).toBe('bitwarden');
    expect(r.ok && r.items.length).toBe(1);
  });
  it('reports bad/empty input', () => {
    expect(parseImport('{ broken', 'x.json')).toEqual({ ok: false, error: 'badJson' });
    expect(parseImport('', 'x.csv')).toEqual({ ok: false, error: 'emptyImport' });
    expect(parseImport('{"foo":1}', 'x.json')).toEqual({ ok: false, error: 'emptyImport' });
  });
  it('guessGenericMapping + export meta', () => {
    expect(guessGenericMapping(['Name', 'Email', 'Pass', 'URI'])).toEqual({ title: 'name', username: 'email', password: 'pass', url: 'uri' });
    const m = exportFileMeta('json', new Date('2026-03-04T00:00:00Z'));
    expect(m.filename).toBe('passvault-export-UNENCRYPTED-2026-03-04.json');
    expect(exportFileMeta('csv').mime).toBe('text/csv');
  });
});

import { DICT as OPT_DICT } from './strings';
describe('options i18n', () => {
  it('every key has non-empty tr and en', () => {
    for (const e of Object.values(OPT_DICT)) { expect(e.tr.length).toBeGreaterThan(0); expect(e.en.length).toBeGreaterThan(0); }
  });
  it('label delegates to the dict', () => {
    expect(label('en', 'security')).toBe('Security');
    expect(label('tr', 'security')).toBe('Güvenlik');
    expect(label('en', 'languageHint')).not.toBe(label('tr', 'languageHint'));
  });
});

describe('change master password', () => {
  it('validates', () => {
    expect(validateChangePassword({ oldPassword: 'a', newPassword: 'ten letters', confirm: 'ten letters' })).toEqual({});
    expect(validateChangePassword({ oldPassword: 'a', newPassword: 'b', confirm: 'b' })).toEqual({ newPassword: 'pwShort' });
    expect(validateChangePassword({ oldPassword: '', newPassword: '', confirm: '' })).toEqual({
      oldPassword: 'pwOldRequired', newPassword: 'pwNewRequired',
    });
    expect(validateChangePassword({ oldPassword: 'a', newPassword: 'b', confirm: 'c' }).confirm).toBe('pwMismatch');
    expect(validateChangePassword({ oldPassword: 'same as new', newPassword: 'same as new', confirm: 'same as new' }).newPassword).toBe('pwSame');
  });
  it('strength buckets', () => {
    expect(passwordStrength('')).toBe('empty');
    expect(passwordStrength('abc')).toBe('weak');
    expect(passwordStrength('abcdefghijkl')).toBe('weak');
    expect(passwordStrength('abcdefg1')).toBe('fair');
    expect(passwordStrength('Abcdefgh1234')).toBe('good');
    expect(passwordStrength('Abcdefgh1234!xyz')).toBe('strong');
  });
  it('maps outcomes', () => {
    expect(classifyChangePw({ ok: true })).toBe('success');
    expect(classifyChangePw({ ok: true, error: 'account-rekey-failed' })).toBe('pwRekey');
    expect(classifyChangePw({ ok: false, error: 'sync-first' })).toBe('pwSync');
    expect(classifyChangePw({ ok: false, error: 'rekey-unknown' })).toBe('pwUnknown');
    expect(classifyChangePw({ ok: false, error: 'server-old' })).toBe('pwServerOld');
    expect(classifyChangePw({ ok: false, error: 'wrong-password' })).toBe('pwWrong');
    expect(classifyChangePw({ ok: false, error: 'unlock first' })).toBe('pwLocked');
    expect(classifyChangePw({ ok: false, error: 'boom' })).toBe('pwFail');
    expect(classifyChangePw({ ok: false })).toBe('pwFail');
    expect(classifyChangePw({ thrown: 'Vault is locked' })).toBe('pwLocked');
  });
  it('has strings in both locales', () => {
    expect(label('tr', 'changePw')).not.toBe(label('en', 'changePw'));
  });
});

describe('encrypted import', () => {
  it('asks for a password, then decrypts native items', async () => {
    const { encryptExport, exportJson } = await import('@core/portability');
    const item = { id: 'a', type: 'login', title: 'T', vaultId: 'v', tags: [], favorite: false, archived: false,
      trashed: false, createdAt: 1, updatedAt: 1, uris: [], sections: [] };
    const file = await encryptExport(exportJson([item as never]), 'secret pw', 1000);
    expect(parseImport(file, 'x.json')).toEqual({ ok: false, error: 'needPassword' });
    expect(await parseEncryptedImport(file, 'nope')).toEqual({ ok: false, error: 'badPassword' });
    const r = await parseEncryptedImport(file, 'secret pw');
    expect(r.ok && r.format).toBe('passvault');
    expect(r.ok && r.items.map((i) => i.title)).toEqual(['T']);
    expect(exportFileMeta('encrypted', new Date('2026-03-04T00:00:00Z')).filename).toBe('passvault-export-ENCRYPTED-2026-03-04.json');
  });
});

describe('parseImportFile: 2FA QR images', () => {
  const img = (name: string, type = 'image/png') => ({
    name, type, arrayBuffer: async () => new ArrayBuffer(0), text: async () => { throw new Error('image read as text'); },
  });
  it('turns each otpauth URI from the QR into a login item', async () => {
    const r = await parseImportFile(img('export.png'), async () => [
      'otpauth://totp/GitHub%3Aalice?secret=JBSWY3DPEHPK3PXP&issuer=GitHub',
      'otpauth://totp/bob%40x.com?secret=JBSWY3DPEHPK3PXP',
    ]);
    if (!r.ok) throw new Error(r.error);
    expect(r.format).toBe('authenticator');
    expect(r.items.map((i) => [i.type, i.title, i.totp])).toEqual([
      ['login', 'GitHub', 'otpauth://totp/GitHub%3Aalice?secret=JBSWY3DPEHPK3PXP&issuer=GitHub'],
      ['login', 'bob@x.com', 'otpauth://totp/bob%40x.com?secret=JBSWY3DPEHPK3PXP'],
    ]);
    const fields = r.items[0]!.sections[0]!.fields;
    expect(fields.find((f) => f.kind === 'text')?.value).toBe('alice');
    expect(fields.some((f) => f.kind === 'otp')).toBe(false);
    expect(r.items[0]!.uris).toEqual([]);
  });
  it('maps decoder failures and detects images by extension too', async () => {
    expect(await parseImportFile(img('shot.JPG', ''), async () => { throw new Error('noQr'); })).toEqual({ ok: false, error: 'qrNone' });
    expect(await parseImportFile(img('a.png'), async () => { throw new Error('notOtpauth'); })).toEqual({ ok: false, error: 'qrNotOtp' });
  });
});

describe('tagCounts', () => {
  it('counts each tag once per item, most used first', () => {
    expect(tagCounts([{ tags: ['work', 'dev'] }, { tags: ['work', 'work'] }, { tags: [] }, { tags: ['a'] }])).toEqual([['work', 2], ['a', 1], ['dev', 1]]);
  });
});

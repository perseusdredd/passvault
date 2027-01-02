import { describe, expect, it } from 'vitest';
import type { VaultItem } from '@core/models/item';
import { parse, serialize } from './csv';
import {
  import1Pux, importBitwarden, importLastPassCsv, importChromeCsv, importKeePassCsv, importGenericCsv,
  importAppleCsv, importFirefoxCsv,
} from './importers';
import { exportCsv, exportJson } from './exporters';
import { detectFormat } from './detect';

const f = (it: VaultItem, label: string): string | undefined =>
  it.sections.flatMap((s) => s.fields).find((x) => x.label === label)?.value;

describe('csv', () => {
  it('round-trips quotes, commas and newlines', () => {
    const rows = [['a', 'b,c', 'd"e'], ['line1\nline2', '', 'x\r\ny']];
    expect(parse(serialize(rows))).toEqual(rows);
  });
  it('parses trailing newline and empty fields', () => {
    expect(parse('a,,c\n')).toEqual([['a', '', 'c']]);
  });
});

describe('importers', () => {
  it('1pux', () => {
    const items = import1Pux({
      accounts: [{ vaults: [{ items: [{ item: {
        categoryUuid: '001',
        overview: { title: 'GitHub', url: 'https://github.com', tags: ['dev'] },
        details: {
          loginFields: [{ designation: 'username', value: 'octo' }, { designation: 'password', value: 'pw1' }],
          notesPlain: 'hi',
          sections: [{ title: '', fields: [{ title: 'one-time password', value: { totp: 'otpauth://totp/x?secret=ABC' } }] }],
        },
      } }] }] }],
    }, 'v1');
    expect(items).toHaveLength(1);
    const it = items[0]!;
    expect(it.type).toBe('login');
    expect(it.title).toBe('GitHub');
    expect(it.vaultId).toBe('v1');
    expect(f(it, 'username')).toBe('octo');
    expect(f(it, 'password')).toBe('pw1');
    expect(it.uris[0]).toEqual({ href: 'https://github.com', match: 'host' });
    expect(it.totp).toBe('otpauth://totp/x?secret=ABC');
    expect(it.notes).toBe('hi');
  });

  it('1pux top-level vaults', () => {
    const items = import1Pux({ vaults: [{ items: [{ categoryUuid: '003', overview: { title: 'N' }, details: { notesPlain: 'x' } }] }] });
    expect(items[0]!.type).toBe('secureNote');
    expect(items[0]!.vaultId).toBe('default');
  });

  it('bitwarden', () => {
    const items = importBitwarden(JSON.stringify({ items: [
      { type: 1, name: 'Site', notes: 'n', login: { username: 'u', password: 'p', totp: 'otpauth://totp/a?secret=Z', uris: [{ uri: 'https://site.com' }] } },
      { type: 3, name: 'Visa', card: { number: '4111', code: '123' } },
    ] }));
    expect(items).toHaveLength(2);
    const it = items[0]!;
    expect(it.title).toBe('Site');
    expect(f(it, 'username')).toBe('u');
    expect(f(it, 'password')).toBe('p');
    expect(it.uris[0]?.href).toBe('https://site.com');
    expect(it.totp).toBe('otpauth://totp/a?secret=Z');
    expect(items[1]!.type).toBe('creditCard');
  });

  it('lastpass', () => {
    const csv = 'url,username,password,extra,name,grouping,totp\nhttps://a.com,bob,"p,w",note,A,Work,SECRET\n';
    const it = importLastPassCsv(csv)[0]!;
    expect(it.title).toBe('A');
    expect(f(it, 'username')).toBe('bob');
    expect(f(it, 'password')).toBe('p,w');
    expect(it.uris[0]?.href).toBe('https://a.com');
    expect(it.totp).toBe('SECRET');
    expect(it.notes).toBe('note');
  });

  it('chrome', () => {
    const it = importChromeCsv('name,url,username,password\nExample,https://example.com,al,secret\n')[0]!;
    expect(it.title).toBe('Example');
    expect(f(it, 'username')).toBe('al');
    expect(f(it, 'password')).toBe('secret');
    expect(it.uris[0]?.href).toBe('https://example.com');
  });

  it('keepass', () => {
    const it = importKeePassCsv('"Title","Username","Password","URL","Notes"\n"KP","ku","kp","https://kp.com","multi\nline"\n')[0]!;
    expect(it.title).toBe('KP');
    expect(f(it, 'password')).toBe('kp');
    expect(it.uris[0]?.href).toBe('https://kp.com');
    expect(it.notes).toBe('multi\nline');
  });

  it('generic mapping by name and index', () => {
    const it = importGenericCsv('Site,Login,Pass,Link\nS,l,p,https://s.com\n', { title: 'site', username: 'login', password: 2, url: 'link' })[0]!;
    expect(it.title).toBe('S');
    expect(f(it, 'username')).toBe('l');
    expect(f(it, 'password')).toBe('p');
    expect(it.uris[0]?.href).toBe('https://s.com');
  });
});

describe('exporters', () => {
  it('csv and json', () => {
    const items = importChromeCsv('name,url,username,password\nE,https://e.com,u,p\n');
    expect(parse(exportCsv(items))[1]).toEqual(['https://e.com', 'u', 'p', 'E', '', '']);
    expect(JSON.parse(exportJson(items))._warning).toBe('UNENCRYPTED EXPORT');
  });
  it('csv keeps fields it has no column for in the notes', () => {
    const base = { id: 'x', vaultId: 'v', tags: [], favorite: false, archived: false, trashed: false, createdAt: 1, updatedAt: 1 };
    const card = { ...base, type: 'creditCard', title: 'Visa', uris: [], notes: 'main card', sections: [{ id: 'main', fields: [
      { id: 'cardholder', label: 'Cardholder name', kind: 'text', value: 'Duru' },
      { id: 'number', label: 'Card number', kind: 'number', value: '4111 1111 1111 4242', concealed: true },
      { id: 'cvv', label: 'Security code', kind: 'password', value: '987', concealed: true },
      { id: 'pin', label: 'PIN', kind: 'password', value: '', concealed: true },
    ] }] } as unknown as VaultItem;
    const login = { ...base, type: 'login', title: 'Site', uris: [{ href: 'https://a.com', match: 'domain' }, { href: 'https://b.com', match: 'domain' }], sections: [
      { id: 'main', fields: [{ id: 'username', label: 'Username', kind: 'text', value: 'u' }, { id: 'password', label: 'Password', kind: 'password', value: 'p' }] },
      { id: 's2', title: 'Extra', fields: [{ id: 'q', label: 'Security question', kind: 'text', value: 'Pet?' }] },
    ] } as unknown as VaultItem;
    const plain = { ...base, type: 'login', title: 'Plain', uris: [], notes: 'n', sections: [{ id: 'main', fields: [{ id: 'username', label: 'Username', kind: 'text', value: 'u' }] }] } as unknown as VaultItem;
    const otpField = { ...plain, totp: undefined, sections: [{ id: 's', fields: [{ id: 'o', label: 'One-time password', kind: 'otp' as const, value: 'GEZDGNBV' }] }] } as unknown as typeof plain;
    expect(parse(exportCsv([otpField]))[1]?.at(-1)).toBe('GEZDGNBV');
    expect(exportCsv([otpField])).not.toContain('One-time password');
    const rows = parse(exportCsv([card, login, plain]));
    expect(rows[1]![4]).toBe('main card\nType: creditCard\nCardholder name: Duru\nCard number: 4111 1111 1111 4242\nSecurity code: 987');
    expect(rows[1]![1]).toBe('');
    // username/password stay in their columns, not repeated in notes; extra URLs kept
    expect(rows[2]!.slice(1, 3)).toEqual(['u', 'p']);
    expect(rows[2]![4]).toBe('Extra / Security question: Pet?\nURL: https://b.com');
    expect(rows[3]![4]).toBe('n'); // nothing extra: notes unchanged
  });
});

describe('detectFormat', () => {
  it('sniffs formats', () => {
    expect(detectFormat({ accounts: [] })).toBe('1pux');
    expect(detectFormat({ items: [] })).toBe('bitwarden');
    expect(detectFormat('{"items":[]}')).toBe('bitwarden');
    expect(detectFormat('url,username,password,extra,name,grouping\n')).toBe('lastpass');
    expect(detectFormat('name,url,username,password\n')).toBe('chrome');
    expect(detectFormat('"Title","Username","Password","URL","Notes"\n')).toBe('keepass');
    expect(detectFormat('a,b,c\n')).toBe('generic');
  });
});

describe('1pux zip + details', () => {
  it('reads a deflated zip, attaches files, splits address, keeps trashed/archived', async () => {
    const { deflateRawSync } = await import('node:zlib');
    const { readZip } = await import('./zip');
    const enc = (s: string) => new TextEncoder().encode(s);
    const entries: Array<[string, Uint8Array]> = [
      ['export.data', enc('{}')], ['files/DOC1__cv.txt', enc('hello')],
    ];
    const parts: Uint8Array[] = []; const cd: Uint8Array[] = []; let off = 0;
    for (const [name, data] of entries) {
      const c = deflateRawSync(data);
      const nm = enc(name);
      const lh = new Uint8Array(30 + nm.length); const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, 8, true); lv.setUint32(18, c.length, true);
      lv.setUint32(22, data.length, true); lv.setUint16(26, nm.length, true); lh.set(nm, 30);
      const ch = new Uint8Array(46 + nm.length); const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true); cv.setUint32(20, c.length, true);
      cv.setUint32(24, data.length, true); cv.setUint16(28, nm.length, true); cv.setUint32(42, off, true); ch.set(nm, 46);
      parts.push(lh, c); cd.push(ch); off += lh.length + c.length;
    }
    const cdSize = cd.reduce((a, b) => a + b.length, 0);
    const end = new Uint8Array(22); const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(10, entries.length, true); ev.setUint32(12, cdSize, true); ev.setUint32(16, off, true);
    const zip = new Uint8Array([...parts, ...cd, end].flatMap((a) => [...a]));
    const files = await readZip(zip);
    expect(new TextDecoder().decode(files.get('files/DOC1__cv.txt'))).toBe('hello');

    const items = import1Pux({ accounts: [{ vaults: [{ items: [
      { item: { categoryUuid: '006', trashed: true, overview: { title: 'CV' },
        details: { documentAttributes: { fileName: 'cv.txt', documentId: 'DOC1' } } } },
      { item: { categoryUuid: '004', state: 'archived', overview: { title: 'Me' },
        details: { sections: [{ fields: [{ title: 'address', value: { address: { street: '1 Main', city: 'Izmir', zip: '35000' } } }] }] } } },
    ] }] }] }, 'v', files);
    expect(items[0]!.trashed).toBe(true);
    expect(items[0]!.attachments?.[0]).toMatchObject({ name: 'cv.txt', size: 5 });
    expect(items[1]!.archived).toBe(true);
    expect(f(items[1]!, 'City')).toBe('Izmir');
  });
});

describe('Apple Passwords and Firefox CSV', () => {
  const APPLE = 'Title,URL,Username,Password,Notes,OTPAuth\n' +
    'GitHub (duru),https://github.com/,duru,gh-pw,work account,otpauth://totp/GitHub:duru?secret=JBSWY3DPEHPK3PXP&issuer=GitHub\n' +
    'Bank,https://bank.example/,me,bank-pw,,\n';
  const FIREFOX = 'url,username,password,httpRealm,formActionOrigin,guid,timeCreated,timeLastUsed,timePasswordChanged\n' +
    'https://zoom.us,duru@x.com,zoom-pw,,https://zoom.us,{a},1,2,3\n' +
    'chrome://FirefoxAccounts,abc,def,Firefox Accounts credentials,,{b},1,2,3\n';

  it('detects both formats (Apple before KeePass, which shares its first columns)', () => {
    expect(detectFormat(APPLE)).toBe('apple');
    expect(detectFormat(FIREFOX)).toBe('firefox');
    expect(detectFormat('Group,Title,Username,Password,URL,Notes\nx,y,z,w,https://a,')).toBe('keepass');
  });

  it('imports Apple rows with their TOTP', () => {
    const items = importAppleCsv(APPLE);
    expect(items.map((i) => i.title)).toEqual(['GitHub (duru)', 'Bank']);
    expect(items[0]!.totp).toContain('otpauth://totp/GitHub:duru');
    expect(items[0]!.notes).toBe('work account');
    expect(items[1]!.totp).toBeUndefined();
    const f = items[0]!.sections.flatMap((s) => s.fields);
    expect(f.find((x) => x.kind === 'password')?.value).toBe('gh-pw');
    expect(f.some((x) => x.kind === 'otp')).toBe(false); // kept once, in item.totp
  });

  it('imports Firefox rows titled by host and skips browser-internal entries', () => {
    const items = importFirefoxCsv(FIREFOX);
    expect(items).toHaveLength(1);
    expect(items[0]!.title).toBe('zoom.us');
    expect(items[0]!.uris[0]!.href).toBe('https://zoom.us');
    expect(items[0]!.sections.flatMap((s) => s.fields).find((x) => x.label === 'username')?.value).toBe('duru@x.com');
  });
});

describe('secrets the importers used to drop', () => {
  it('reads semicolon CSVs and Bitwarden / KeePass 1 / Dashlane column names', async () => {
    const { parseImport } = await import('@/options/logic');
    const one = (csv: string) => { const r = parseImport(csv, 'x.csv'); if (!r.ok) throw new Error(r.error); return r.items[0]!; };
    const semi = one('title;url;username;password\nSite;https://a.com;u;p,1');
    expect([semi.title, f(semi, 'username'), f(semi, 'password')]).toEqual(['Site', 'u', 'p,1']);
    const bw = one('folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\nWork,1,login,Site,n,PIN: 1234,0,https://a.com,u,p,JBSWY3DPEHPK3PXP');
    expect([bw.title, f(bw, 'username'), f(bw, 'password'), bw.totp, bw.tags, bw.uris[0]?.href]).toEqual(['Site', 'u', 'p', 'JBSWY3DPEHPK3PXP', ['Work'], 'https://a.com']);
    expect(bw.notes).toBe('n\nfields: PIN: 1234');
    const kp = one('"Account","Login Name","Password","Web Site","Comments"\n"Site","u","p","https://a.com","c"');
    expect([kp.title, f(kp, 'username'), f(kp, 'password'), kp.notes]).toEqual(['Site', 'u', 'p', 'c']);
    const dash = one('username,username2,username3,title,password,note,url,category,otpUrl\nu,u2,,Site,p,c,https://a.com,Work,otpauth://totp/x?secret=ABC');
    expect([dash.notes, dash.totp]).toEqual(['c\nusername2: u2', 'otpauth://totp/x?secret=ABC']);
    const extra = one('title,url,username,password,notes,tags,recovery codes,pin\nBank,https://bank.com,u,p,n,Work,AAAA-BBBB,1234');
    expect([extra.notes, extra.tags]).toEqual(['n\nrecovery codes: AAAA-BBBB\npin: 1234', ['Work']]);
    const proton = 'type,name,url,email,username,password,note,totp,createTime,modifyTime,vault\n';
    const byMail = one(`${proton}login,GitHub,"https://github.com, https://gist.github.com/a,b",me@x.com,,pw,n,,1,1,Personal`);
    expect([f(byMail, 'username'), byMail.notes]).toEqual(['me@x.com', 'n\nvault: Personal']);
    expect(byMail.uris.map((u) => u.href)).toEqual(['https://github.com', 'https://gist.github.com/a,b']);
    const both = one(`${proton}login,GitHub,"a.com,b.com",me@x.com,me,pw,,,1,1,`);
    expect([f(both, 'username'), both.notes, both.uris.length]).toEqual(['me', 'email: me@x.com', 2]);
    expect(parseImport('foo,bar\n1,2', 'x.csv')).toEqual({ ok: false, error: 'csvColumns' });
  });

  it("round-trips PassVault's own plain JSON export and refuses Bitwarden's encrypted one", async () => {
    const { parseImport } = await import('@/options/logic');
    const item = importGenericCsv('title,url,username,password\nSite,https://a.com,u,p', { title: 'title', url: 'url', username: 'username', password: 'password' });
    const r = parseImport(exportJson(item), 'x.json');
    expect(r.ok && r.format).toBe('passvault');
    expect(r.ok && r.items).toEqual(item);
    expect(parseImport('{"encrypted": true, "items": [{"type":1,"name":"2.abc|x"}]}', 'x.json')).toEqual({ ok: false, error: 'bwEncrypted' });
  });

  it('Bitwarden SSH keys and passkeys', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const b64u = (b: ArrayBuffer) => Buffer.from(b).toString('base64url');
    const pkcs8 = b64u(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
    const left: string[] = [];
    const cred = { credentialId: '00112233-4455-6677-8899-aabbccddeeff', keyCurve: 'P-256', keyValue: pkcs8, rpId: 'a.com', userHandle: 'dXNlcg', userName: 'me', counter: '0', creationDate: '2026-01-01T00:00:00Z' };
    const items = importBitwarden({ items: [
      { type: 1, name: 'Site', login: { username: 'u', fido2Credentials: [cred, { ...cred, keyValue: 'AA' }] } },
      { type: 5, name: 'Key', sshKey: { privateKey: 'PRIV', publicKey: 'PUB', keyFingerprint: 'FP' } },
    ] }, 'v', left);
    expect(items.map((i) => i.type)).toEqual(['login', 'passkey', 'sshKey']);
    expect(items[1]!.passkey).toMatchObject({ credentialId: 'ABEiM0RVZneImaq7zN3u_w', rpId: 'a.com', userName: 'me', userHandle: 'dXNlcg', privateKey: pkcs8 });
    expect(items[1]!.passkey!.publicKey).toBe(b64u(await crypto.subtle.exportKey('spki', pair.publicKey)));
    expect(left).toEqual(['Site: passkey']);
    expect(items[2]!.sections[0]!.fields.map((x) => [x.label, x.value, !!x.concealed])).toEqual([['private key', 'PRIV', true], ['public key', 'PUB', false], ['fingerprint', 'FP', false]]);
  });

  it('1pux: SSH key, dates as ISO, oversized attachments reported', () => {
    const left: string[] = [];
    const [it1] = import1Pux({ vaults: [{ items: [{ categoryUuid: '114', overview: { title: 'K' }, details: {
      documentAttributes: { documentId: 'd1', fileName: 'big.bin' },
      sections: [{ fields: [
        { title: 'private key', value: { sshKey: { privateKey: 'PRIV', metadata: { publicKey: 'PUB', fingerprint: 'FP' } } } },
        { title: 'valid from', value: { date: 1_767_225_600 } },
      ] }],
    } }] }] }, 'v', new Map([['files/d1__big.bin', new Uint8Array(6 * 1024 * 1024)]]), left);
    expect(it1!.type).toBe('sshKey');
    expect(f(it1!, 'private key')).toBe('PRIV');
    expect(f(it1!, 'valid from')).toBe('2026-01-01');
    expect(left).toEqual(['K: big.bin']);
  });
});

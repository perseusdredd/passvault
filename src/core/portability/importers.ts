import { parseOtpauth } from '@core/totp';
import type { Field, FieldKind, ItemType, Section, Uri, VaultItem } from '@core/models/item';
import { parse } from './csv';
import { b64encode } from '@core/crypto/b64';

type Obj = Record<string, unknown>;

const uuid = (): string => crypto.randomUUID();
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function mkField(label: string, kind: FieldKind, value: string, concealed?: boolean): Field {
  const f: Field = { id: uuid(), label, kind, value };
  if (concealed) f.concealed = true;
  return f;
}

function mkUris(urls: string[]): Uri[] {
  const seen = new Set<string>();
  const out: Uri[] = [];
  for (const u of urls) {
    const href = u.trim();
    if (!href || seen.has(href)) continue;
    seen.add(href);
    out.push({ href, match: 'host' });
  }
  return out;
}

function mkItem(
  vaultId: string,
  type: ItemType,
  title: string,
  o: { uris?: string[]; sections?: Section[]; notes?: string; totp?: string; tags?: string[]; favorite?: boolean; archived?: boolean; trashed?: boolean; attachments?: VaultItem['attachments']; createdAt?: number; updatedAt?: number },
): VaultItem {
  const now = Date.now();
  const item: VaultItem = {
    id: uuid(),
    type,
    title: title || 'Untitled',
    vaultId,
    tags: o.tags ?? [],
    favorite: o.favorite ?? false,
    archived: o.archived ?? false,
    trashed: o.trashed ?? false,
    createdAt: o.createdAt ?? now,
    updatedAt: o.updatedAt ?? now,
    uris: mkUris(o.uris ?? []),
    sections: (o.sections ?? []).filter((s) => s.fields.length > 0),
  };
  if (o.notes) item.notes = o.notes;
  if (o.totp) item.totp = o.totp;
  if (o.attachments?.length) item.attachments = o.attachments;
  return item;
}

function section(title: string | undefined, fields: Field[]): Section {
  const s: Section = { id: uuid(), fields: fields.filter((f) => f.value !== '') };
  if (title) s.title = title;
  return s;
}

function loginSection(username: string, password: string, totp?: string): Section {
  const fs: Field[] = [];
  if (username) fs.push(mkField('username', 'text', username));
  if (password) fs.push(mkField('password', 'password', password, true));
  if (totp) fs.push(mkField('one-time password', 'otp', totp, true));
  return section('Login', fs);
}

// ---------------------------------------------------------------- 1Password

const PUX_TYPES: Record<string, ItemType> = {
  '001': 'login', '002': 'creditCard', '003': 'secureNote', '004': 'identity',
  '005': 'password', '006': 'document', '100': 'license', '101': 'bankAccount',
  '102': 'database', '103': 'driverLicense', '104': 'license', '105': 'identity',
  '106': 'passport', '107': 'identity', '108': 'ssn', '109': 'wirelessRouter',
  '110': 'server', '111': 'emailAccount', '112': 'apiCredential', '113': 'medicalRecord',
};

const ADDR_LABELS: Record<string, string> = { street: 'Address', city: 'City', state: 'State', zip: 'Postal code', country: 'Country' };

function puxValue(v: unknown): { kind: FieldKind; value: string; concealed: boolean } | null {
  if (!isObj(v)) return null;
  for (const [k, raw] of Object.entries(v)) {
    if (raw == null || raw === '') continue;
    const value = str(raw);
    switch (k) {
      case 'string': return { kind: 'text', value, concealed: false };
      case 'concealed': return { kind: 'password', value, concealed: true };
      case 'totp': return { kind: 'otp', value, concealed: true };
      case 'email': return { kind: 'email', value: isObj(raw) ? str(raw['email_address']) : value, concealed: false };
      case 'url': return { kind: 'url', value, concealed: false };
      case 'phone': return { kind: 'phone', value, concealed: false };
      case 'date': return { kind: 'date', value, concealed: false };
      case 'monthYear': return { kind: 'monthYear', value: /^\d{6}$/.test(value) ? `${value.slice(4)}/${value.slice(0, 4)}` : value, concealed: false };
      case 'creditCardNumber': return { kind: 'number', value, concealed: true };
      case 'creditCardType': case 'menu': case 'gender': return { kind: 'text', value, concealed: false };
      case 'address': return { kind: 'address', value: isObj(raw) ? Object.values(raw).map(str).filter(Boolean).join(', ') : value, concealed: false };
      case 'reference': return { kind: 'reference', value, concealed: false };
      default: return { kind: 'text', value: isObj(raw) ? JSON.stringify(raw) : value, concealed: false };
    }
  }
  return null;
}

function isOtpAuth(v: string): boolean { return v.startsWith('otpauth://'); }

function puxItem(raw: Obj, vaultId: string, files?: Map<string, Uint8Array>): VaultItem | null {
  const it = isObj(raw['item']) ? (raw['item'] as Obj) : raw;
  const overview = isObj(it['overview']) ? (it['overview'] as Obj) : {};
  const details = isObj(it['details']) ? (it['details'] as Obj) : {};
  const type = PUX_TYPES[str(it['categoryUuid'])] ?? 'secureNote';
  const title = str(overview['title']);

  const urls: string[] = [];
  if (str(overview['url'])) urls.push(str(overview['url']));
  for (const u of arr(overview['urls'])) if (isObj(u) && str(u['url'])) urls.push(str(u['url']));

  const sections: Section[] = [];
  let username = '';
  let password = '';
  let totp = '';
  for (const lf of arr(details['loginFields'])) {
    if (!isObj(lf)) continue;
    const d = str(lf['designation']);
    const v = str(lf['value']);
    if (d === 'username' && !username) username = v;
    else if (d === 'password' && !password) password = v;
  }
  if (!password && str(details['password'])) password = str(details['password']);

  const extra: Section[] = [];
  for (const s of arr(details['sections'])) {
    if (!isObj(s)) continue;
    const fields: Field[] = [];
    for (const f of arr(s['fields'])) {
      if (!isObj(f)) continue;
      const pv = puxValue(f['value']);
      if (!pv) continue;
      const label = str(f['title']) || str(f['id']) || 'field';
      if (pv.kind === 'address' && isObj(f['value']) && isObj((f['value'] as Obj)['address'])) {
        // separate fields so card/identity autofill can map them
        const a = (f['value'] as Obj)['address'] as Obj;
        for (const [k, l] of Object.entries(ADDR_LABELS)) if (str(a[k])) fields.push(mkField(l, 'text', str(a[k])));
        continue;
      }
      if (pv.kind === 'otp') { if (!totp) totp = pv.value; }
      else if (pv.kind === 'text' && isOtpAuth(pv.value)) { if (!totp) totp = pv.value; }
      fields.push(mkField(label, pv.kind, pv.value, pv.concealed));
    }
    extra.push(section(str(s['title']) || undefined, fields));
  }

  if (username || password || type === 'login' || type === 'password') sections.push(loginSection(username, password));
  sections.push(...extra);

  const attachments: NonNullable<VaultItem['attachments']> = [];
  const docAttrs = isObj(details['documentAttributes']) ? (details['documentAttributes'] as Obj) : null;
  const docs = [...(docAttrs ? [docAttrs] : []), ...arr(details['sections']).flatMap((s) => (isObj(s) ? arr(s['fields']) : [])
    .flatMap((f) => (isObj(f) && isObj(f['value']) && isObj((f['value'] as Obj)['file']) ? [(f['value'] as Obj)['file'] as Obj] : [])))];
  let total = 0;
  for (const d of docs) {
    const docId = str(d['documentId']);
    const key = files && docId ? [...files.keys()].find((k) => k.startsWith(`files/${docId}`)) : undefined;
    const data = key ? files!.get(key) : undefined;
    // same limits as the vault: 5 MB/file, 20 MB/item
    if (!data || data.length > 5 * 1024 * 1024 || total + data.length > 20 * 1024 * 1024) continue;
    total += data.length;
    const name = str(d['fileName']) || str(d['name']) || 'file';
    attachments.push({ id: uuid(), name, mime: 'application/octet-stream', size: data.length, dataB64: b64encode(data) });
  }

  return mkItem(vaultId, type, title, {
    uris: urls,
    sections,
    notes: str(details['notesPlain']),
    totp,
    attachments,
    tags: arr(overview['tags']).map(str).filter(Boolean),
    favorite: it['favIndex'] === 1,
    archived: it['state'] === 'archived',
    trashed: it['trashed'] === true,
    createdAt: typeof it['createdAt'] === 'number' ? (it['createdAt'] as number) * 1000 : undefined,
    updatedAt: typeof it['updatedAt'] === 'number' ? (it['updatedAt'] as number) * 1000 : undefined,
  });
}

export function import1Pux(exportData: unknown, defaultVaultId = 'default', files?: Map<string, Uint8Array>): VaultItem[] {
  const out: VaultItem[] = [];
  if (!isObj(exportData)) return out;
  const vaults: unknown[] = [];
  if (Array.isArray(exportData['vaults'])) vaults.push(...exportData['vaults']);
  for (const a of arr(exportData['accounts'])) if (isObj(a)) vaults.push(...arr(a['vaults']));
  for (const v of vaults) {
    if (!isObj(v)) continue;
    for (const it of arr(v['items'])) {
      if (!isObj(it)) continue;
      const m = puxItem(it, defaultVaultId, files);
      if (m) out.push(m);
    }
  }
  return out;
}

// ---------------------------------------------------------------- Bitwarden

export function importBitwarden(json: unknown, defaultVaultId = 'default'): VaultItem[] {
  let data: unknown = json;
  if (typeof json === 'string') {
    try { data = JSON.parse(json); } catch { return []; }
  }
  if (!isObj(data)) return [];
  const folders = new Map<string, string>();
  for (const f of arr(data['folders'])) if (isObj(f)) folders.set(str(f['id']), str(f['name']));
  const out: VaultItem[] = [];
  for (const raw of arr(data['items'])) {
    if (!isObj(raw)) continue;
    const t = Number(raw['type']);
    const sections: Section[] = [];
    let type: ItemType = 'secureNote';
    const urls: string[] = [];
    let totp = '';
    if (t === 1 && isObj(raw['login'])) {
      const l = raw['login'] as Obj;
      type = 'login';
      for (const u of arr(l['uris'])) if (isObj(u) && str(u['uri'])) urls.push(str(u['uri']));
      totp = str(l['totp']);
      sections.push(loginSection(str(l['username']), str(l['password']), totp));
    } else if (t === 3 && isObj(raw['card'])) {
      const c = raw['card'] as Obj;
      type = 'creditCard';
      sections.push(section('Card', [
        mkField('cardholder', 'text', str(c['cardholderName'])),
        mkField('type', 'text', str(c['brand'])),
        mkField('number', 'number', str(c['number']), true),
        mkField('expiry', 'monthYear', [str(c['expMonth']), str(c['expYear'])].filter(Boolean).join('/')),
        mkField('verification number', 'password', str(c['code']), true),
      ]));
    } else if (t === 4 && isObj(raw['identity'])) {
      const id = raw['identity'] as Obj;
      type = 'identity';
      const labels: Array<[string, FieldKind]> = [
        ['title', 'text'], ['firstName', 'text'], ['middleName', 'text'], ['lastName', 'text'],
        ['username', 'text'], ['company', 'text'], ['ssn', 'text'], ['passportNumber', 'text'],
        ['licenseNumber', 'text'], ['email', 'email'], ['phone', 'phone'], ['address1', 'address'],
        ['address2', 'address'], ['address3', 'address'], ['city', 'text'], ['state', 'text'],
        ['postalCode', 'text'], ['country', 'text'],
      ];
      sections.push(section('Identity', labels.map(([k, kind]) => mkField(k, kind, str(id[k])))));
    }
    const custom: Field[] = [];
    for (const f of arr(raw['fields'])) {
      if (!isObj(f)) continue;
      const ft = Number(f['type']);
      const name = str(f['name']) || 'field';
      const value = str(f['value']);
      if (isOtpAuth(value) && !totp) totp = value;
      custom.push(mkField(name, ft === 1 ? 'password' : 'text', value, ft === 1));
    }
    if (custom.length) sections.push(section('Custom fields', custom));
    const folder = folders.get(str(raw['folderId']));
    out.push(mkItem(defaultVaultId, type, str(raw['name']), {
      uris: urls,
      sections,
      notes: str(raw['notes']),
      totp,
      tags: folder ? [folder] : [],
      favorite: raw['favorite'] === true,
    }));
  }
  return out;
}

// ---------------------------------------------------------------- CSV based

interface Table { header: string[]; rows: string[][] }

function toTable(text: string): Table {
  const all = parse(text).filter((r) => r.some((c) => c !== ''));
  const header = (all[0] ?? []).map((h) => h.trim().toLowerCase());
  return { header, rows: all.slice(1) };
}

function colGetter(t: Table): (row: string[], name: string) => string {
  const idx = new Map<string, number>();
  t.header.forEach((h, i) => { if (!idx.has(h)) idx.set(h, i); });
  return (row, name) => {
    const i = idx.get(name);
    return i === undefined ? '' : (row[i] ?? '');
  };
}

function hostOf(url: string): string {
  try { return new URL(url).hostname; } catch { return url; }
}

function loginFromCols(
  vaultId: string,
  o: { title: string; url: string; username: string; password: string; notes: string; totp: string; tags?: string[] },
): VaultItem {
  const isNote = o.url === 'http://sn';
  const hasCreds = o.username !== '' || o.password !== '' || o.totp !== '';
  const type: ItemType = isNote && !hasCreds ? 'secureNote' : 'login';
  return mkItem(vaultId, type, o.title || hostOf(o.url), {
    uris: isNote ? [] : [o.url],
    sections: type === 'login' ? [loginSection(o.username, o.password, o.totp)] : [],
    notes: o.notes,
    totp: o.totp,
    tags: o.tags,
  });
}

export function importLastPassCsv(text: string, defaultVaultId = 'default'): VaultItem[] {
  const t = toTable(text);
  const g = colGetter(t);
  return t.rows.map((r) => {
    const grouping = g(r, 'grouping');
    return loginFromCols(defaultVaultId, {
      title: g(r, 'name'), url: g(r, 'url'), username: g(r, 'username'), password: g(r, 'password'),
      notes: g(r, 'extra'), totp: g(r, 'totp'), tags: grouping ? [grouping] : [],
    });
  });
}

/** One login item per otpauth:// URI (e.g. a Google Authenticator export): title = issuer, username = account. */
export function importOtpauthList(uris: string[], defaultVaultId = 'default'): VaultItem[] {
  return uris.map((totp) => {
    const p = parseOtpauth(totp);
    return loginFromCols(defaultVaultId, { title: p.issuer || p.label || 'Authenticator', url: '', username: p.label ?? '', password: '', notes: '', totp });
  });
}

export function importChromeCsv(text: string, defaultVaultId = 'default'): VaultItem[] {
  const t = toTable(text);
  const g = colGetter(t);
  return t.rows.map((r) => loginFromCols(defaultVaultId, {
    title: g(r, 'name'), url: g(r, 'url'), username: g(r, 'username'), password: g(r, 'password'),
    notes: g(r, 'note') || g(r, 'notes'), totp: '',
  }));
}

/** Apple Passwords / iCloud Keychain export (TOTP in the OTPAuth column). */
export function importAppleCsv(text: string, defaultVaultId = 'default'): VaultItem[] {
  const t = toTable(text);
  const g = colGetter(t);
  return t.rows.map((r) => {
    const otp = g(r, 'otpauth').trim();
    return loginFromCols(defaultVaultId, {
      title: g(r, 'title'), url: g(r, 'url'), username: g(r, 'username'), password: g(r, 'password'),
      notes: g(r, 'notes'), totp: isOtpAuth(otp) ? otp : '',
    });
  });
}

/** Firefox export: no titles (host of the URL is used), browser-internal rows (chrome://) skipped. */
export function importFirefoxCsv(text: string, defaultVaultId = 'default'): VaultItem[] {
  const t = toTable(text);
  const g = colGetter(t);
  return t.rows
    .filter((r) => /^https?:\/\//i.test(g(r, 'url').trim()))
    .map((r) => loginFromCols(defaultVaultId, {
      title: '', url: g(r, 'url'), username: g(r, 'username'), password: g(r, 'password'), notes: '', totp: '',
    }));
}

export function importKeePassCsv(text: string, defaultVaultId = 'default'): VaultItem[] {
  const t = toTable(text);
  const g = colGetter(t);
  return t.rows.map((r) => {
    const group = g(r, 'group');
    return loginFromCols(defaultVaultId, {
      title: g(r, 'title'), url: g(r, 'url') || g(r, 'web site'), username: g(r, 'username') || g(r, 'user name'),
      password: g(r, 'password'), notes: g(r, 'notes'), totp: g(r, 'totp'), tags: group ? [group] : [],
    });
  });
}

export interface GenericMapping {
  title?: string | number;
  username?: string | number;
  password?: string | number;
  url?: string | number;
  notes?: string | number;
  totp?: string | number;
}

/** First row is treated as a header (column names are matched case-insensitively). */
export function importGenericCsv(text: string, mapping: GenericMapping, defaultVaultId = 'default'): VaultItem[] {
  const t = toTable(text);
  const resolve = (m: string | number | undefined): number => {
    if (m === undefined) return -1;
    if (typeof m === 'number') return m;
    return t.header.indexOf(m.trim().toLowerCase());
  };
  const ix = {
    title: resolve(mapping.title), username: resolve(mapping.username), password: resolve(mapping.password),
    url: resolve(mapping.url), notes: resolve(mapping.notes), totp: resolve(mapping.totp),
  };
  const at = (r: string[], i: number): string => (i < 0 ? '' : (r[i] ?? ''));
  return t.rows.map((r) => loginFromCols(defaultVaultId, {
    title: at(r, ix.title), url: at(r, ix.url), username: at(r, ix.username),
    password: at(r, ix.password), notes: at(r, ix.notes), totp: at(r, ix.totp),
  }));
}

import { t, type StringKey } from './strings';
import { DEFAULT_SETTINGS, type Settings } from '@core/models/settings';
import type { VaultItem } from '@core/models/item';
import {
  detectFormat, readZip, import1Pux, importBitwarden, importLastPassCsv, importChromeCsv, importKeePassCsv, importOtpauthList, importAppleCsv, importFirefoxCsv,
  importGenericCsv, parseCsv, type GenericMapping, type ImportFormat,
  isEncryptedExport, decryptExport, importNative, ExportPasswordError,
} from '@core/portability';

export const MIN_POLL_SECONDS = 15;

export type SyncSettings = Settings['sync'];

export interface FormState {
  settings: Settings;
  loaded: boolean;
}

export type FormAction =
  | { type: 'load'; settings: Settings }
  | { type: 'set'; patch: Partial<Omit<Settings, 'sync'>> }
  | { type: 'setSync'; patch: Partial<SyncSettings> };

export const initialFormState: FormState = { settings: DEFAULT_SETTINGS, loaded: false };

/** Clamp to a finite integer >= min. Non-numeric input falls back to `fallback`. */
export function clampInt(value: unknown, min: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return Math.max(min, fallback);
  return Math.max(min, Math.floor(n));
}

export function clampAutoLock(value: unknown): number {
  return clampInt(value, 0, DEFAULT_SETTINGS.autoLockMinutes);
}

export function clampClipboard(value: unknown): number {
  return clampInt(value, 0, DEFAULT_SETTINGS.clipboardClearSeconds);
}

export function clampPoll(value: unknown): number {
  return clampInt(value, MIN_POLL_SECONDS, DEFAULT_SETTINGS.sync.pollSeconds);
}

/** True when `url` parses as an http(s) URL. */
export function isValidHttpUrl(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  const s = url.trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.length > 0;
  } catch {
    return false;
  }
}

/** Normalise settings so persisted values always satisfy the invariants. */
export function sanitize(s: Settings): Settings {
  const sync: SyncSettings = {
    ...s.sync,
    pollSeconds: clampPoll(s.sync.pollSeconds),
  };
  if (sync.serverUrl !== undefined) {
    const trimmed = sync.serverUrl.trim();
    if (trimmed === '') delete sync.serverUrl;
    else sync.serverUrl = trimmed;
  }
  return {
    ...s,
    autoLockMinutes: clampAutoLock(s.autoLockMinutes),
    clipboardClearSeconds: clampClipboard(s.clipboardClearSeconds),
    sync,
  };
}

export function formReducer(state: FormState, action: FormAction): FormState {
  switch (action.type) {
    case 'load':
      return {
        settings: sanitize({
          ...DEFAULT_SETTINGS,
          ...action.settings,
          sync: { ...DEFAULT_SETTINGS.sync, ...action.settings.sync },
        }),
        loaded: true,
      };
    case 'set':
      return { ...state, settings: sanitize({ ...state.settings, ...action.patch }) };
    case 'setSync':
      return {
        ...state,
        settings: sanitize({ ...state.settings, sync: { ...state.settings.sync, ...action.patch } }),
      };
  }
}

/** Build the minimal patch turning `prev` into `next`. Empty object when equal. */
export function diff(prev: Settings, next: Settings): Partial<Settings> {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(next) as Array<keyof Settings>) {
    if (key === 'sync') continue;
    if (prev[key] !== next[key]) patch[key] = next[key];
  }
  const a = prev.sync;
  const b = next.sync;
  // only what changed: the sync section switches sync on and off behind this form's back
  const sync = Object.fromEntries((['enabled', 'serverUrl', 'pollSeconds'] as const).filter((k) => a[k] !== b[k]).map((k) => [k, b[k]]));
  if (Object.keys(sync).length) patch['sync'] = sync;
  return patch as Partial<Settings>;
}

export function isEmptyPatch(patch: Partial<Settings>): boolean {
  return Object.keys(patch).length === 0;
}

/** Validation message key for the sync section, or null when fine. */
export function validateSync(sync: SyncSettings): 'urlInvalid' | null {
  if (sync.enabled && !isValidHttpUrl(sync.serverUrl)) return 'urlInvalid';
  if (sync.serverUrl && !isValidHttpUrl(sync.serverUrl)) return 'urlInvalid';
  return null;
}

type Locale = Settings['locale'];

export type { StringKey };

export function label(locale: Locale, key: StringKey): string {
  return t(key, locale);
}

/** Human readable duration for minutes: 0 -> never. */
/** Clipboard clear time for Settings: '45 sn', '2 dk', '1 dk 30 sn', 'Hiçbir zaman' for 0. */
export function formatSeconds(locale: Locale, seconds: number): string {
  if (!(seconds > 0)) return locale === 'tr' ? 'Hiçbir zaman' : 'Never';
  const [m, s] = [Math.floor(seconds / 60), Math.round(seconds % 60)];
  const sec = locale === 'tr' ? 'sn' : 's';
  const min = locale === 'tr' ? 'dk' : 'min';
  if (m === 0) return `${s} ${sec}`;
  return s ? `${m} ${min} ${s} ${sec}` : `${m} ${min}`;
}

export function formatMinutes(locale: Locale, minutes: number): string {
  if (minutes <= 0) return locale === 'tr' ? 'Hiçbir zaman' : 'Never';
  if (minutes < 60) return locale === 'tr' ? `${minutes} dk` : `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hs = locale === 'tr' ? `${h} sa` : `${h} h`;
  return m ? `${hs} ${m} ${locale === 'tr' ? 'dk' : 'min'}` : hs;
}

export function errorMessage(e: unknown, locale?: Locale): string {
  if (locale && e instanceof Error && e.message === 'vault is locked') return t('vaultLocked', locale);
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  return 'Unknown error';
}

// ------------------------------------------------------------------ sync form

export interface SyncFormInput { serverUrl: string; accountId?: string; token?: string }
export type SyncFormErrors = Partial<Record<'serverUrl' | 'accountId' | 'token', 'urlInvalid' | 'required'>>;

/** Validate the register (url only) or link (url + accountId + token) form. */
export function validateSyncForm(mode: 'register' | 'link', f: SyncFormInput): SyncFormErrors {
  const errors: SyncFormErrors = {};
  if (!isValidHttpUrl(f.serverUrl)) errors.serverUrl = 'urlInvalid';
  if (mode === 'link') {
    if (!(f.accountId ?? '').trim()) errors.accountId = 'required';
    if (!(f.token ?? '').trim()) errors.token = 'required';
  }
  return errors;
}

export function hasErrors(e: object): boolean {
  return Object.keys(e).length > 0;
}

export interface LinkKit { serverUrl: string; accountId: string; token: string }

/** Plain-text link kit for copying. Contains the secret token: show once, never persist or log. */
export function formatLinkKit(kit: LinkKit): string {
  return `Server: ${kit.serverUrl.trim()}\nAccount ID: ${kit.accountId}\nToken: ${kit.token}`;
}

/** Normalise form fields before sending (trim everything). */
export function normalizeSyncInput(f: SyncFormInput): { serverUrl: string; accountId: string; token: string } {
  return { serverUrl: f.serverUrl.trim(), accountId: (f.accountId ?? '').trim(), token: (f.token ?? '').trim() };
}

export function formatLastSync(locale: Locale, ts: number | undefined): string {
  if (!ts || !Number.isFinite(ts)) return label(locale, 'never');
  return new Date(ts).toLocaleString(locale === 'tr' ? 'tr-TR' : 'en-US');
}

/** A sync error code from the background, in words; codes without words stay as they are. */
export function syncErrorText(locale: Locale, code: string | undefined): string {
  if (!code) return '';
  const status = Number(/\((\d+)\)$/.exec(code)?.[1] ?? 0);
  if (code === 'network') return label(locale, 'syncErrOffline');
  if (code === 'storage-full') return label(locale, 'syncErrFull');
  if (code === 'invalid server url') return label(locale, 'urlInvalid');
  if (code === 'locked') return label(locale, 'vaultLocked');
  if (status === 401) return label(locale, 'syncErrSignedOut');
  if (status === 413) return label(locale, 'syncErrTooLarge');
  if (status === 429) return label(locale, 'syncErrBusy');
  if (status >= 500) return label(locale, 'syncErrServer');
  return code;
}

// -------------------------------------------------------------- import/export

export type ImportParse =
  /** leftOut: "item: file" names the file holds but the import cannot take */
  | { ok: true; format: ImportFormat; items: VaultItem[]; leftOut?: string[] }
  | { ok: false; error: 'pux1Zip' | 'bwEncrypted' | 'csvColumns' | 'badJson' | 'emptyImport' | 'needPassword' | 'badPassword' | 'qrNone' | 'qrNotOtp' };

/** Guess a generic CSV mapping from header names (first matching header wins). */
export function guessGenericMapping(headerRow: string[]): GenericMapping {
  const h = headerRow.map((x) => x.trim().toLowerCase());
  const find = (...names: string[]): string | undefined => names.find((n) => h.includes(n));
  const m: GenericMapping = {};
  const title = find('title', 'name', 'account', 'başlık', 'ad');
  const username = find('username', 'login_username', 'user name', 'login name', 'user', 'login', 'kullanıcı adı', 'email', 'e-posta');
  const password = find('password', 'login_password', 'pass', 'pwd', 'parola', 'şifre');
  const url = find('url', 'login_uri', 'uri', 'website', 'web site', 'adres', 'site');
  const notes = find('notes', 'note', 'comments', 'extra', 'notlar', 'not');
  const totp = find('totp', 'login_totp', 'otpauth', 'otpurl', 'otpsecret', 'otp');
  const tags = find('tags', 'folder', 'group', 'grouping', 'category');
  if (title) m.title = title;
  if (username) m.username = username;
  if (password) m.password = password;
  if (url) m.url = url;
  if (notes) m.notes = notes;
  if (totp) m.totp = totp;
  if (tags) m.tags = tags;
  return m;
}

type ImportFile = { name: string; type?: string; arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string> };
const decodeQrImage = async (f: ImportFile) => (await import('@/popup/qrImage')).otpauthListFromImageFile(f as unknown as Blob);

/** Like parseImport, but opens .1pux zip archives (JSON + attachments) and 2FA / Google Authenticator export QR images first. */
export async function parseImportFile(file: ImportFile, decodeQr: (f: ImportFile) => Promise<string[]> = decodeQrImage): Promise<ImportParse> {
  if (file.type?.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name)) {
    try {
      const items = importOtpauthList(await decodeQr(file));
      return items.length ? { ok: true, format: 'authenticator', items } : { ok: false, error: 'qrNotOtp' };
    } catch (e) {
      return { ok: false, error: (e as Error).message === 'notOtpauth' ? 'qrNotOtp' : 'qrNone' };
    }
  }
  const buf = new Uint8Array(await file.arrayBuffer());
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b;
  if (!isZip) return parseImport(new TextDecoder().decode(buf), file.name);
  try {
    const files = await readZip(buf);
    const data = files.get('export.data');
    if (!data) return { ok: false, error: 'pux1Zip' };
    const leftOut: string[] = [];
    const items = import1Pux(JSON.parse(new TextDecoder().decode(data)) as unknown, 'default', files, leftOut);
    return items.length ? { ok: true, format: '1pux', items, leftOut } : { ok: false, error: 'emptyImport' };
  } catch {
    return { ok: false, error: 'pux1Zip' };
  }
}

/** Turn raw file text into items using format detection. Pure; never throws. */
export function parseImport(text: string, fileName: string): ImportParse {
  if (/\.1pux$/i.test(fileName.trim())) return { ok: false, error: 'pux1Zip' };
  const clean = text.replace(/^﻿/, '').trimStart();
  if (clean.startsWith('PK')) return { ok: false, error: 'pux1Zip' };
  if (isEncryptedExport(clean)) return { ok: false, error: 'needPassword' };
  // Bitwarden's "encrypted JSON": its values are ciphertext only Bitwarden can open
  if (clean.startsWith('{') && /"encrypted"\s*:\s*true/.test(clean.slice(0, 300))) return { ok: false, error: 'bwEncrypted' };
  const format = detectFormat(clean);
  const leftOut: string[] = [];
  let items: VaultItem[] = [];
  try {
    if (format === '1pux' || format === 'bitwarden' || format === 'passvault') {
      const json: unknown = JSON.parse(clean);
      items = format === '1pux' ? import1Pux(json) : format === 'passvault' ? importNative(json) : importBitwarden(json, 'default', leftOut);
    } else if (format === 'lastpass') items = importLastPassCsv(clean);
    else if (format === 'chrome') items = importChromeCsv(clean);
    else if (format === 'keepass') items = importKeePassCsv(clean);
    else if (format === 'apple') items = importAppleCsv(clean);
    else if (format === 'firefox') items = importFirefoxCsv(clean);
    else if (clean.startsWith('{') || clean.startsWith('[')) {
      JSON.parse(clean);
      return { ok: false, error: 'emptyImport' };
    } else {
      const header = parseCsv(clean)[0];
      if (!header) return { ok: false, error: 'emptyImport' };
      const map = guessGenericMapping(header);
      if (map.password === undefined && map.totp === undefined) return { ok: false, error: 'csvColumns' };
      items = importGenericCsv(clean, map);
    }
  } catch (e) {
    if (e instanceof SyntaxError) return { ok: false, error: 'badJson' };
    return { ok: false, error: 'emptyImport' };
  }
  if (items.length === 0) return { ok: false, error: 'emptyImport' };
  return { ok: true, format, items, leftOut };
}

/** Decrypt a password-protected PassVault export and read its items. Never throws. */
export async function parseEncryptedImport(text: string, password: string): Promise<ImportParse> {
  let plain: string;
  try {
    plain = await decryptExport(text, password);
  } catch (e) {
    return { ok: false, error: e instanceof ExportPasswordError ? 'badPassword' : 'badJson' };
  }
  try {
    const items = importNative(JSON.parse(plain));
    return items.length ? { ok: true, format: 'passvault', items } : { ok: false, error: 'emptyImport' };
  } catch {
    return { ok: false, error: 'badJson' };
  }
}

export interface ImportPreview { format: ImportFormat; count: number; titles: string[]; byType: Array<[VaultItem['type'], number]> }

/** Preview mapping: count, per-type counts (most first), plus up to `max` titles. */
export function previewItems(format: ImportFormat, items: VaultItem[], max = 5): ImportPreview {
  const counts = new Map<VaultItem['type'], number>();
  for (const i of items) counts.set(i.type, (counts.get(i.type) ?? 0) + 1);
  const byType = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { format, count: items.length, titles: items.slice(0, max).map((i) => i.title || '(untitled)'), byType };
}

const TYPE_KEYS: Partial<Record<VaultItem['type'], StringKey>> = {
  login: 'tLogin', password: 'tPassword', secureNote: 'tNote', creditCard: 'tCard', identity: 'tIdentity', bankAccount: 'tBank', passkey: 'tPasskey',
};

/** "12 giriş · 3 kart · 1 not"; types without a translation count as "diğer". */
export function typeCountsText(locale: 'tr' | 'en', byType: ImportPreview['byType']): string {
  const merged = new Map<StringKey, number>();
  for (const [type, n] of byType) {
    const k = TYPE_KEYS[type] ?? 'tOther';
    merged.set(k, (merged.get(k) ?? 0) + n);
  }
  return [...merged].map(([k, n]) => `${n} ${t(k, locale)}`).join(' · ');
}

// ------------------------------------------------------- change master password

export interface ChangePwInput { oldPassword: string; newPassword: string; confirm: string }
export type ChangePwErrorKey = 'pwOldRequired' | 'pwNewRequired' | 'pwShort' | 'pwMismatch' | 'pwSame';
export type ChangePwErrors = Partial<Record<'oldPassword' | 'newPassword' | 'confirm', ChangePwErrorKey>>;

/** Validate the change-password form. Passwords are not trimmed (spaces are legal). */
export function validateChangePassword(f: ChangePwInput): ChangePwErrors {
  const e: ChangePwErrors = {};
  if (f.oldPassword === '') e.oldPassword = 'pwOldRequired';
  if (f.newPassword === '') e.newPassword = 'pwNewRequired';
  else if (f.newPassword.length < 10) e.newPassword = 'pwShort'; // as when creating a vault
  else if (f.newPassword === f.oldPassword) e.newPassword = 'pwSame';
  if (f.newPassword !== f.confirm) e.confirm = 'pwMismatch';
  return e;
}

export type PwStrength = 'empty' | 'weak' | 'fair' | 'good' | 'strong';

/** Cheap strength bucket from length and character classes. A hint only, never a gate. */
export function passwordStrength(pw: string): PwStrength {
  if (pw === '') return 'empty';
  const classes =
    Number(/[a-z]/.test(pw)) + Number(/[A-Z]/.test(pw)) + Number(/[0-9]/.test(pw)) + Number(/[^A-Za-z0-9]/.test(pw));
  if (pw.length < 8) return 'weak';
  if (pw.length >= 16 && classes >= 3) return 'strong';
  if (pw.length >= 12 && classes >= 3) return 'good';
  if (classes >= 2) return 'fair';
  return 'weak';
}

export type ChangePwResult = { ok: boolean; error?: string };
export type ChangePwOutcome = 'success' | 'pwRekey' | 'pwSync' | 'pwUnknown' | 'pwOnServer' | 'pwServerOld' | 'pwWrong' | 'pwWait' | 'pwLocked' | 'pwFail';

/** Map the rpc result (or a thrown error message) to an outcome. */
export function classifyChangePw(r: ChangePwResult | { thrown: string }): ChangePwOutcome {
  if ('thrown' in r) return classifyChangePwError(r.thrown);
  if (r.ok) return r.error === 'account-rekey-failed' ? 'pwRekey' : 'success';
  return classifyChangePwError(r.error);
}

function classifyChangePwError(error: string | undefined): ChangePwOutcome {
  const m = (error ?? '').toLowerCase();
  if (m.includes('wrong-password') || m.includes('wrong password')) return 'pwWrong';
  if (m.startsWith('throttled')) return 'pwWait';
  if (m === 'sync-first') return 'pwSync';
  if (m === 'rekey-unknown') return 'pwUnknown';
  if (m === 'changed-on-server') return 'pwOnServer';
  if (m === 'server-old') return 'pwServerOld';
  if (m.includes('unlock') || m.includes('locked')) return 'pwLocked';
  return 'pwFail';
}

export function exportFileMeta(format: 'json' | 'csv' | 'encrypted', now: Date = new Date()): { filename: string; mime: string } {
  const day = now.toISOString().slice(0, 10);
  if (format === 'encrypted') return { filename: `passvault-export-ENCRYPTED-${day}.json`, mime: 'application/json' };
  return format === 'json'
    ? { filename: `passvault-export-UNENCRYPTED-${day}.json`, mime: 'application/json' }
    : { filename: `passvault-export-UNENCRYPTED-${day}.csv`, mime: 'text/csv' };
}

/** Tags with how many items carry them, most used first, then A-Z. */
export function tagCounts(items: ReadonlyArray<{ tags: string[] }>): Array<[string, number]> {
  const n = new Map<string, number>();
  for (const it of items) for (const t of new Set(it.tags)) n.set(t, (n.get(t) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

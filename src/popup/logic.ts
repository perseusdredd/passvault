/**
 * Pure view logic for the popup: filtering, grouping, formatting, strength,
 * TOTP countdown math, item templates and validation. No DOM, no rpc, no secrets
 * are logged here — everything is deterministic and unit-tested.
 */
import type { Field, FieldKind, ItemMeta, ItemType, Section, Uri, VaultItem } from '@core/models/item';
import type { GeneratorOptions } from '@/lib/rpc';
import { foldSearch } from '@core/models/tag';
import type { StringKey } from './strings';

/* ------------------------------------------------------------------ types */

export const ITEM_TYPE_LABELS: Record<ItemType, string> = {
  login: 'Login',
  password: 'Password',
  secureNote: 'Secure Note',
  creditCard: 'Credit Card',
  identity: 'Identity',
  bankAccount: 'Bank Account',
  apiCredential: 'API Credential',
  sshKey: 'SSH Key',
  database: 'Database',
  license: 'Software License',
  wirelessRouter: 'Wireless Router',
  medicalRecord: 'Medical Record',
  passport: 'Passport',
  driverLicense: 'Driver License',
  ssn: 'Social Security',
  emailAccount: 'Email Account',
  server: 'Server',
  document: 'Document',
  passkey: 'Passkey',
};

/** Types the editor can create today. */
export const EDITABLE_TYPES: readonly ItemType[] = [
  'login', 'password', 'secureNote', 'creditCard', 'identity', 'bankAccount',
];

export const FIELD_KINDS: ReadonlyArray<{ kind: FieldKind; label: string }> = [
  { kind: 'text', label: 'Text' },
  { kind: 'password', label: 'Password' },
  { kind: 'email', label: 'Email' },
  { kind: 'url', label: 'URL' },
  { kind: 'otp', label: 'One-time password' },
  { kind: 'date', label: 'Date' },
  { kind: 'monthYear', label: 'Month / year' },
  { kind: 'phone', label: 'Phone' },
  { kind: 'number', label: 'Number' },
  { kind: 'address', label: 'Address' },
];

export function typeLabel(type: ItemType): string {
  return ITEM_TYPE_LABELS[type] ?? type;
}

/** Short glyph used inside the avatar for non-login types. */
export function typeGlyph(type: ItemType): string {
  switch (type) {
    case 'login': return '\u{1F511}';
    case 'password': return '•••';
    case 'secureNote': return '\u{1F4DD}';
    case 'creditCard': return '\u{1F4B3}';
    case 'identity': return '\u{1F464}';
    case 'bankAccount': return '\u{1F3E6}';
    default: return typeLabel(type).slice(0, 1).toUpperCase();
  }
}

/* -------------------------------------------------------------- filtering */

export interface ListFilter {
  query?: string;
  type?: ItemType | 'all';
  includeArchived?: boolean;
  /** Only archived items (the list's "Archive" chip). */
  archivedOnly?: boolean;
  /** Only items with a one-time password ('has:2fa'). */
  otpOnly?: boolean;
  includeTrashed?: boolean;
  favoritesOnly?: boolean;
  tag?: string | null;
}

function tokenize(q: string): string[] {
  return q.toLowerCase().split(/\s+/).filter(Boolean);
}

/** All whitespace-separated tokens must appear in title, tags or type label. */
export function matchesQuery(item: ItemMeta, query: string): boolean {
  const tokens = tokenize(query);
  if (tokens.length === 0) return true;
  const hay = [item.title, ...item.tags, typeLabel(item.type)].join('\n').toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

export function filterItems(items: readonly ItemMeta[], f: ListFilter = {}): ItemMeta[] {
  return items.filter((it) => {
    if (it.trashed && !f.includeTrashed) return false;
    if (f.archivedOnly ? !it.archived : it.archived && !f.includeArchived) return false;
    if (f.type && f.type !== 'all' && it.type !== f.type) return false;
    if (f.favoritesOnly && !it.favorite) return false;
    if (f.otpOnly && !it.otp) return false;
    if (f.tag && !it.tags.some((t) => foldSearch(t) === foldSearch(f.tag!))) return false;
    return matchesQuery(it, f.query ?? '');
  });
}

export function compareTitles(a: ItemMeta, b: ItemMeta): number {
  return a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true })
    || a.id.localeCompare(b.id);
}

export type SortBy = 'title' | 'updated' | 'used';
export const SORT_OPTIONS: readonly SortBy[] = ['title', 'used', 'updated'];

/** `used` maps item id -> last-used ms; never-used items sink to the bottom (A-Z). */
export function sortItems(items: readonly ItemMeta[], by: SortBy = 'title', used: Readonly<Record<string, number>> = {}): ItemMeta[] {
  const copy = [...items];
  if (by === 'updated') copy.sort((a, b) => b.updatedAt - a.updatedAt || compareTitles(a, b));
  else if (by === 'used') copy.sort((a, b) => (used[b.id] ?? 0) - (used[a.id] ?? 0) || compareTitles(a, b));
  else copy.sort(compareTitles);
  return copy;
}

/** Distinct tags across items, A-Z. */
export function allTags(items: readonly ItemMeta[]): string[] {
  return [...new Set(items.flatMap((i) => i.tags))].sort((a, b) => a.localeCompare(b));
}

/**
 * Tag chips to show: all when expanded or few; else the `max` most used (alphabetical among them),
 * plus the active tag if it is not one of them. `hidden` = how many stay behind "+N".
 */
export function visibleTags(items: readonly ItemMeta[], active: string | null, expanded: boolean, max = 6): { shown: string[]; hidden: number } {
  const all = allTags(items);
  if (expanded || all.length <= max + 1) return { shown: all, hidden: 0 }; // "+1" would just hide one chip
  const count = new Map<string, number>();
  for (const i of items) for (const t of i.tags) count.set(t, (count.get(t) ?? 0) + 1);
  const top = new Set([...all].sort((a, b) => (count.get(b)! - count.get(a)!) || a.localeCompare(b)).slice(0, max));
  if (active && all.includes(active)) top.add(active);
  return { shown: all.filter((t) => top.has(t)), hidden: all.length - top.size };
}

/** Record a use: newest kept, capped so the map never grows without bound. */
export const USED_MAX = 300;
export function markUsed(used: Readonly<Record<string, number>>, id: string, now: number, max = USED_MAX): Record<string, number> {
  const rows = Object.entries({ ...used, [id]: now }).sort((a, b) => b[1] - a[1]).slice(0, max);
  return Object.fromEntries(rows);
}

/** Parse the persisted map defensively (corrupt storage must not break the list). */
export function parseUsed(raw: string | null): Record<string, number> {
  try {
    const v: unknown = JSON.parse(raw ?? '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter(([, t]) => typeof t === 'number' && Number.isFinite(t)));
  } catch {
    return {};
  }
}

/* --------------------------------------------------------------- grouping */

export interface ItemGroup {
  key: string;
  label: string;
  items: ItemMeta[];
}

/** 'flat' keeps the given order in one unlabeled group (used for non-A-Z sorts). */
export type GroupBy = 'alpha' | 'type' | 'none' | 'flat';

export function groupLetter(title: string): string {
  const c = title.trim().charAt(0).toUpperCase();
  return /\p{L}/u.test(c) ? c : '#'; // any alphabet: Ö, Ş and İ get their own group
}

/** Favorites float to the top as their own group; the rest follow `by`. */
export function groupItems(items: readonly ItemMeta[], by: GroupBy = 'alpha', siteIds?: ReadonlySet<string>): ItemGroup[] {
  if (by === 'flat') return items.length ? [{ key: 'all', label: '', items: [...items] }] : [];
  const all = sortItems(items, 'title');
  // logins for the browser tab the popup was opened on come first (extension only)
  const site = siteIds?.size ? all.filter((i) => siteIds.has(i.id)) : [];
  const sorted = site.length ? all.filter((i) => !siteIds!.has(i.id)) : all;
  const favs = sorted.filter((i) => i.favorite);
  const rest = sorted.filter((i) => !i.favorite);
  const groups: ItemGroup[] = site.length ? [{ key: 'site', label: 'This site', items: site }] : [];
  if (favs.length) groups.push({ key: 'fav', label: 'Favorites', items: favs });

  if (by === 'none') {
    if (rest.length) groups.push({ key: 'all', label: favs.length ? 'All items' : '', items: rest });
    return groups;
  }
  const map = new Map<string, ItemGroup>();
  for (const it of rest) {
    const key = by === 'type' ? it.type : groupLetter(it.title);
    const label = by === 'type' ? typeLabel(it.type) : key;
    let g = map.get(key);
    if (!g) { g = { key, label, items: [] }; map.set(key, g); }
    g.items.push(it);
  }
  const extra = [...map.values()].sort((a, b) => {
    if (a.label === '#') return 1;
    if (b.label === '#') return -1;
    return a.label.localeCompare(b.label);
  });
  return groups.concat(extra);
}

/* ------------------------------------------------------------- formatting */

export function formatTotp(code: string): string {
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  return code;
}

export function maskValue(len = 12): string {
  return '•'.repeat(Math.max(4, Math.min(len, 24)));
}

export type TimeUnit = 'now' | 'min' | 'h' | 'd' | 'mo' | 'y';

/** Locale-neutral breakdown of an age; UI maps `unit` to a localized string. */
export function relativeParts(ts: number, now: number): { unit: TimeUnit; n: number } {
  const diff = Math.max(0, now - ts);
  const s = Math.floor(diff / 1000);
  if (s < 60) return { unit: 'now', n: 0 };
  const m = Math.floor(s / 60);
  if (m < 60) return { unit: 'min', n: m };
  const h = Math.floor(m / 60);
  if (h < 24) return { unit: 'h', n: h };
  const d = Math.floor(h / 24);
  if (d < 30) return { unit: 'd', n: d };
  const mo = Math.floor(d / 30);
  if (mo < 12) return { unit: 'mo', n: mo };
  return { unit: 'y', n: Math.floor(mo / 12) };
}

export function relativeTime(ts: number, now: number): string {
  const { unit, n } = relativeParts(ts, now);
  return unit === 'now' ? 'just now' : `${n} ${unit} ago`;
}

export function initialOf(title: string): string {
  const c = title.trim().charAt(0);
  return c ? c.toUpperCase() : '?';
}

/** Deterministic hue (0-359) from a string, used for avatar colors. */
export function avatarHue(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return h % 360;
}

export function hostOf(href: string): string {
  try {
    return new URL(href.includes('://') ? href : `https://${href}`).hostname;
  } catch {
    return href;
  }
}

export function safeHref(href: string): string | null {
  if (/^\s*(javascript|data|vbscript|file|blob|about):/i.test(href)) return null;
  try {
    const u = new URL(href.includes('://') ? href : `https://${href}`);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/* --------------------------------------------------------------- strength */

export interface Strength {
  score: 0 | 1 | 2 | 3 | 4;
  label: 'Empty' | 'Very weak' | 'Weak' | 'Fair' | 'Strong' | 'Excellent';
  bits: number;
}

/** Rough entropy estimate (charset size x length, penalising repetition). */
export function passwordStrength(pw: string): Strength {
  if (!pw) return { score: 0, label: 'Empty', bits: 0 };
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^A-Za-z0-9]/.test(pw)) pool += 32;
  const unique = new Set(pw).size;
  const effectiveLen = Math.min(pw.length, unique * 2);
  let bits = effectiveLen * Math.log2(Math.max(pool, 2));
  if (/^(.)\1+$/.test(pw)) bits = Math.min(bits, 8);
  if (/^(password|123456|qwerty|letmein|admin)/i.test(pw)) bits = Math.min(bits, 20);
  bits = Math.round(bits);
  if (bits < 28) return { score: 0, label: 'Very weak', bits };
  if (bits < 40) return { score: 1, label: 'Weak', bits };
  if (bits < 60) return { score: 2, label: 'Fair', bits };
  if (bits < 80) return { score: 3, label: 'Strong', bits };
  return { score: 4, label: 'Excellent', bits };
}

/* ------------------------------------------------------------------- TOTP */

export const DEFAULT_TOTP_PERIOD = 30;

/** Fraction of the period remaining, clamped to [0, 1]. */
export function totpFraction(secondsLeft: number, period = DEFAULT_TOTP_PERIOD): number {
  if (period <= 0) return 0;
  return Math.min(1, Math.max(0, secondsLeft / period));
}

/** SVG stroke-dashoffset for a ring of radius r showing `fraction` remaining. */
export function ringOffset(fraction: number, radius: number): number {
  const c = 2 * Math.PI * radius;
  return c * (1 - Math.min(1, Math.max(0, fraction)));
}

/** Seconds left from an absolute deadline, rounded up, never negative. */
export function secondsUntil(deadlineMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((deadlineMs - nowMs) / 1000));
}

export function totpUrgent(secondsLeft: number): boolean {
  return secondsLeft <= 5;
}

/** Accepts a full otpauth:// URI or a bare base32 secret; returns an otpauth URI or null. */
export function normalizeTotpInput(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  if (/^(otpauth|steam):\/\//i.test(v)) return v;
  const secret = v.replace(/[\s-]/g, '').toUpperCase();
  if (/^[A-Z2-7]{8,}=*$/.test(secret)) return `otpauth://totp/PassVault?secret=${secret}`;
  return null;
}

/* ------------------------------------------------------- templates/editor */

export function newId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function mk(id: string, label: string, kind: FieldKind, concealed = false): Field {
  const field: Field = { id, label, kind, value: '' };
  if (concealed) field.concealed = true;
  return field;
}

export function templateSections(type: ItemType): Section[] {
  switch (type) {
    case 'login':
      return [{ id: 'main', fields: [mk('username', 'Username', 'text'), mk('password', 'Password', 'password', true)] }];
    case 'password':
      return [{ id: 'main', fields: [mk('password', 'Password', 'password', true)] }];
    case 'creditCard':
      return [{
        id: 'main',
        fields: [
          mk('cardholder', 'Cardholder name', 'text'),
          mk('number', 'Card number', 'number', true),
          mk('expiry', 'Expiry', 'monthYear'),
          mk('cvv', 'Security code', 'password', true),
          mk('pin', 'PIN', 'password', true),
        ],
      }];
    case 'identity':
      return [{
        id: 'main',
        fields: [
          mk('firstName', 'First name', 'text'),
          mk('lastName', 'Last name', 'text'),
          mk('email', 'Email', 'email'),
          mk('phone', 'Phone', 'phone'),
          mk('company', 'Company', 'text'),
          mk('address', 'Address', 'address'),
          mk('address2', 'Address line 2', 'text'),
          mk('city', 'City', 'text'),
          mk('state', 'State / Province', 'text'),
          mk('zip', 'Postal code', 'text'),
          mk('country', 'Country', 'text'),
        ],
      }];
    case 'bankAccount':
      return [{
        id: 'main',
        fields: [
          mk('bankName', 'Bank name', 'text'),
          mk('holder', 'Account holder', 'text'),
          mk('iban', 'IBAN', 'text'),
          mk('swift', 'SWIFT / BIC', 'text'),
          mk('pin', 'PIN', 'password', true),
        ],
      }];
    default:
      return [];
  }
}

/** IBAN format + ISO 13616 mod-97 check (spaces and case ignored). Only a hint: never blocks saving. */
export function ibanValid(raw: string): boolean {
  const v = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(v)) return false;
  if (v.startsWith('TR') && v.length !== 26) return false;
  let rem = 0;
  for (const ch of v.slice(4) + v.slice(0, 4)) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

export function newItem(type: ItemType, vaultId: string, id: string, now: number): VaultItem {
  return {
    id, type, title: '', vaultId, tags: [], favorite: false, archived: false, trashed: false,
    createdAt: now, updatedAt: now, uris: [], sections: templateSections(type), notes: '',
  };
}

/** The new item as another type: what was typed stays (title, notes, site, fields both types have, added fields). */
export function withType(item: VaultItem, type: ItemType): VaultItem {
  const next = newItem(type, item.vaultId, item.id, item.createdAt);
  const typed = new Map(item.sections.flatMap((s) => s.fields).map((f) => [f.id, f.value]));
  for (const f of next.sections.flatMap((s) => s.fields)) f.value = typed.get(f.id) ?? f.value;
  const known = new Set([item.type, type].flatMap((x) => templateSections(x).flatMap((s) => s.fields.map((f) => f.id))));
  const added = item.sections.flatMap((s) => s.fields).filter((f) => !known.has(f.id));
  if (added.length) next.sections = next.sections[0]
    ? [{ ...next.sections[0], fields: [...next.sections[0].fields, ...added] }, ...next.sections.slice(1)]
    : [{ id: 'main', fields: added }];
  return { ...next, title: item.title, ...(item.notes ? { notes: item.notes } : {}), ...(type === 'login' ? { uris: item.uris } : {}) };
}

export function fieldInputType(
  kind: FieldKind,
  concealed?: boolean,
): 'text' | 'password' | 'email' | 'url' | 'tel' | 'date' {
  if (concealed) return 'password';
  switch (kind) {
    case 'password': return 'password';
    case 'email': return 'email';
    case 'url': return 'url';
    case 'phone': return 'tel';
    case 'date': return 'date';
    default: return 'text';
  }
}

export function isSecretField(field: Field): boolean {
  return !!field.concealed || field.kind === 'password';
}

export { parseTags } from '@core/models/tag';

export type ValidationCode = 'title' | 'fieldName' | 'uri' | 'totp';

export interface ValidationResult {
  ok: boolean;
  errors: Record<string, string>;
  /** Same keys as `errors`, with a locale-neutral code the UI can translate. */
  codes: Record<string, ValidationCode>;
}

/** `stored`: addresses the item already has; imports bring some that are not websites (androidapp://), and the editor shows only the first. */
export function validateItem(item: VaultItem, totpInput?: string, stored: readonly Uri[] = []): ValidationResult {
  const errors: Record<string, string> = {};
  const codes: Record<string, ValidationCode> = {};
  if (!item.title.trim()) { errors.title = 'Title is required.'; codes.title = 'title'; }
  for (const s of item.sections) {
    for (const fl of s.fields) {
      if (!fl.label.trim()) { errors[`label:${fl.id}`] = 'Field name is required.'; codes[`label:${fl.id}`] = 'fieldName'; }
    }
  }
  const known = new Set(stored.map((u) => u.href));
  for (const u of item.uris) {
    if (u.href.trim() && !known.has(u.href) && !(u.match === 'regex' ? isRegex(u.href) : safeHref(u.href))) { errors.uri = 'Enter a valid http(s) address.'; codes.uri = 'uri'; }
  }
  if (totpInput && totpInput.trim() && normalizeTotpInput(totpInput) === null) {
    errors.totp = 'Enter an otpauth:// link or a base32 secret.';
    codes.totp = 'totp';
  }
  return { ok: Object.keys(errors).length === 0, errors, codes };
}

const isRegex = (s: string): boolean => { try { return !!new RegExp(s); } catch { return false; } };

/** Earlier imports stored the 2FA secret twice. The editor shows (and saves) only the 2FA box, so the two cannot drift apart. */
export function withoutTotpTwin(item: VaultItem): VaultItem {
  if (item.type !== 'login' || !item.totp) return item;
  return { ...item, sections: item.sections.map((s) => ({ ...s, fields: s.fields.filter((f) => f.kind !== 'otp' || f.value !== item.totp) })) };
}

/** Drop empty URIs, trim title/labels/tags before saving; stamps updatedAt. */
export function prepareForSave(item: VaultItem, totpInput: string | undefined, now: number): VaultItem {
  const totp = totpInput !== undefined ? normalizeTotpInput(totpInput) : null;
  const out: VaultItem = {
    ...item,
    title: item.title.trim(),
    uris: item.uris.filter((u) => u.href.trim()).map((u) => ({ ...u, href: u.href.trim() })),
    sections: item.sections.map((s) => ({
      ...s,
      fields: s.fields.map((fl) => ({ ...fl, label: fl.label.trim() })),
    })),
    tags: [...new Set(item.tags.map((t) => t.trim()).filter(Boolean))],
    updatedAt: now,
  };
  if (totp) out.totp = totp; else delete out.totp;
  return out;
}

export function hasTotp(item: VaultItem): boolean {
  return !!item.totp || item.sections.some((s) => s.fields.some((fl) => fl.kind === 'otp' && fl.value !== ''));
}

/** Detect lock-related failures coming back from the background. */
export function isLockedError(message: string): boolean {
  return /\blocked\b|not unlocked|vault is locked/i.test(message);
}

/* ------------------------------------------------------- field labels */

// Labels the app's own templates and the importers store in English (or that other managers export).
const FIELD_LABELS: Record<string, string> = {
  'username': 'flabel.username',
  'user name': 'flabel.username',
  'benutzername': 'flabel.username',
  'password': 'flabel.password',
  'parola': 'flabel.password',
  'şifre': 'flabel.password',
  'one-time password': 'flabel.otp',
  'otp': 'flabel.otp',
  'totp': 'flabel.otp',
  '2fa': 'flabel.otp',
  'one time password': 'flabel.otp',
  'email': 'flabel.email',
  'e-mail': 'flabel.email',
  'e-posta': 'flabel.email',
  'cardholder name': 'flabel.cardholder',
  'cardholder': 'flabel.cardholder',
  'name on card': 'flabel.cardholder',
  'card number': 'flabel.cardNumber',
  'expiry': 'flabel.expiry',
  'expiry date': 'flabel.expiry',
  'expiration': 'flabel.expiry',
  'expiration date': 'flabel.expiry',
  'expires': 'flabel.expiry',
  'security code': 'flabel.cvv',
  'cvv': 'flabel.cvv',
  'cvc': 'flabel.cvv',
  'verification number': 'flabel.cvv',
  'first name': 'flabel.firstName',
  'last name': 'flabel.lastName',
  'phone': 'flabel.phone',
  'telephone': 'flabel.phone',
  'phone number': 'flabel.phone',
  'company': 'flabel.company',
  'address': 'flabel.address',
  'address line 2': 'flabel.address2',
  'city': 'flabel.city',
  'state / province': 'flabel.state',
  'state': 'flabel.state',
  'province': 'flabel.state',
  'postal code': 'flabel.zip',
  'zip': 'flabel.zip',
  'zip code': 'flabel.zip',
  'postcode': 'flabel.zip',
  'country': 'flabel.country',
  'website': 'flabel.website',
  'bank name': 'flabel.bankName',
  'bank': 'flabel.bankName',
  'account holder': 'flabel.holder',
  'account name': 'flabel.holder',
  'url': 'flabel.website',
  'web site': 'flabel.website',
};

/** strings key for a well-known field label (display only; the stored label never changes), else null. */
export function fieldLabelKey(label: string): string | null {
  return FIELD_LABELS[label.trim().toLowerCase()] ?? null;
}

/** strings key for a well-known section title ('Login' from importers), else null. */
export function sectionTitleKey(title: string): string | null {
  return title.trim().toLowerCase() === 'login' ? 'flabel.loginSection' : null;
}

/**
 * Copy of an item for 'Kopyasını oluştur': same fields, URLs, tags, notes and TOTP under a new title.
 * Not copied: id (the store assigns one), history, attachments, favorite/trash flags, passkey keys.
 */
export function duplicateItem(item: VaultItem, suffix: string): VaultItem {
  const { history: _h, attachments: _a, passkey: _p, ...rest } = item as VaultItem & { passkey?: unknown };
  return {
    ...structuredClone(rest),
    id: '', title: `${item.title} ${suffix}`.trim(), favorite: false, trashed: false, archived: false, createdAt: 0, updatedAt: 0,
  };
}

/** Origin of an http(s) page URL, null for anything else (new tab, extension pages, file://). */
export function httpOrigin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------- strength / i18n */

/** Stable dictionary key suffix for a strength label. */
export function strengthKey(label: Strength['label']): string {
  return label === 'Very weak' ? 'veryWeak' : label.toLowerCase();
}

/* ---------------------------------------------------------------- history */

export interface HistoryEntry {
  index: number;
  at: number;
  /** True for the newest version (what is currently stored). */
  newest: boolean;
}

/** Newest first; drops malformed rows; marks the newest entry. */
export function sortHistory(versions: ReadonlyArray<{ at: number; index: number }> | undefined | null): HistoryEntry[] {
  const rows = (versions ?? [])
    .filter((v) => Number.isFinite(v.at) && Number.isInteger(v.index) && v.index >= 0)
    .sort((a, b) => b.at - a.at || b.index - a.index);
  return rows.map((v, i) => ({ index: v.index, at: v.at, newest: i === 0 }));
}

/** Absolute timestamp for display, e.g. "2026-11-19 14:05". Pass `timeZone` for determinism. */
export function formatTimestamp(at: number, locale: 'tr' | 'en', timeZone?: string): string {
  try {
    const opts: Intl.DateTimeFormatOptions = {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
      ...(timeZone ? { timeZone } : {}),
    };
    return new Intl.DateTimeFormat(locale === 'tr' ? 'tr-TR' : 'en-GB', opts).format(new Date(at));
  } catch {
    return new Date(at).toISOString();
  }
}

/* ------------------------------------------------------------------ share */

export type ShareErrorKind = 'noServer' | 'locked' | 'generic';

/** Classify a share.create failure (from `error` or a thrown message). */
export function shareErrorKind(message: string | undefined | null): ShareErrorKind {
  const m = (message ?? '').toLowerCase();
  if (/no-server|no server|not configured/.test(m)) return 'noServer';
  if (isLockedError(m)) return 'locked';
  return 'generic';
}

/**
 * Accept only https links (http only for localhost dev) with a host. Returns the
 * normalized URL, or null if it must not be shown/copied as a share link.
 */
export function validateShareLink(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const raw = url.trim();
  if (!raw || /\s/.test(raw)) return null;
  try {
    const u = new URL(raw);
    if (!u.hostname) return null;
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
    if (u.protocol === 'https:' || (u.protocol === 'http:' && local)) return u.toString();
    return null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ attachments */

/** Client-side guard so we never read absurdly large files into memory (the service enforces its own cap). */
export const ATTACH_CLIENT_MAX_BYTES = 25 * 1024 * 1024;

/** Human-readable byte size: 0 B, 1.5 KB, 2.0 MB. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(1)} ${units[i]}`;
}

/** Strip the `data:...;base64,` prefix from a FileReader data URL. Returns '' when malformed. */
export function dataUrlToBase64(url: string): string {
  const m = /^data:[^,]*;base64,(.*)$/s.exec(url);
  return m?.[1] ?? '';
}

/** Mime type to send; browsers give '' for unknown files. */
export function normalizeMime(mime: string | undefined | null): string {
  const m = (mime ?? '').trim().toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(m) ? m : 'application/octet-stream';
}

/** Safe download filename: drops path separators/control chars; never empty. */
export function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const s = name.replace(/[\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return s === '' || s === '.' || s === '..' ? 'attachment' : s.slice(0, 200);
}

export type AttachErrorKind = 'locked' | 'tooLarge' | 'syncFull' | 'other';
export const ATTACH_ERROR_KEY = {
  tooLarge: 'attach.tooLarge', syncFull: 'attach.syncFull', locked: 'attach.failed', other: 'attach.failed',
} as const satisfies Record<AttachErrorKind, StringKey>;

export function attachErrorKind(msg: string | undefined | null): AttachErrorKind {
  const m = (msg ?? '').toLowerCase();
  if (m.includes('too-large') || m.includes('too large') || m.includes('toolarge')) return 'tooLarge';
  if (m === 'sync-full') return 'syncFull';
  if (isLockedError(msg ?? '')) return 'locked';
  return 'other';
}

/** Validate a picked file before reading it. Returns an error kind or null. */
export function validateAttachFile(size: number): 'empty' | 'tooLarge' | null {
  if (!(size > 0)) return 'empty';
  if (size > ATTACH_CLIENT_MAX_BYTES) return 'tooLarge';
  return null;
}

/* -------------------------------------------------- account-to-account share */

/** Trim and validate a recipient account id. Returns the id, or null if malformed. */
export function validateAccountId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{2,127}$/.test(s) ? s : null;
}

export type AccountShareErrorKind = 'noServer' | 'noRecipient' | 'locked' | 'generic';

export function accountShareErrorKind(message: string | undefined | null): AccountShareErrorKind {
  const m = (message ?? '').toLowerCase();
  if (/no-recipient|no recipient|recipient/.test(m)) return 'noRecipient';
  if (/no-server|no server|not configured/.test(m)) return 'noServer';
  if (isLockedError(m)) return 'locked';
  return 'generic';
}

export interface InboxRow { id: string; from: string; title: string }

/** Defensive normalisation of the inbox list: drops malformed rows, titles fall back to ''. */
export function normalizeInbox(list: unknown): InboxRow[] {
  if (!Array.isArray(list)) return [];
  const out: InboxRow[] = [];
  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    const { id, from, title } = r as Record<string, unknown>;
    if (typeof id !== 'string' || id === '') continue;
    out.push({ id, from: typeof from === 'string' ? from : '', title: typeof title === 'string' ? title.trim() : '' });
  }
  return out;
}

/** Shorten a long account id for display: "abcd1234…wxyz". */
export function shortAccountId(id: string, max = 16): string {
  if (id.length <= max) return id;
  const half = Math.floor((max - 1) / 2);
  return `${id.slice(0, half)}…${id.slice(id.length - half)}`;
}

/** Badge text for the inbox count ("9+" cap, '' for none). */
export function inboxBadge(n: number): string {
  if (!(n > 0)) return '';
  return n > 9 ? '9+' : String(Math.floor(n));
}

export * from './watchtower-logic';

export type SyncIndicator =
  | { kind: 'off' }
  | { kind: 'ok'; lastSyncAt: number | null }
  | { kind: 'error' }
  | { kind: 'disabled' }
  /** the server no longer accepts this device's login (signedOut: this device left sync on purpose) */
  | { kind: 'relogin'; signedOut: boolean };

/** What the vault list shows about sync, from sync.status + account.info. */
export function syncIndicator(
  status: { enabled: boolean; configured: boolean; lastSyncAt?: number; lastError?: string } | null,
  accountEmail: string | null,
): SyncIndicator {
  if (!status) return { kind: 'off' };
  if (status.configured && status.lastError && /\(401\)$/.test(status.lastError)) return { kind: 'relogin', signedOut: false };
  // signed out of sync on this device but the email account is still known: offer to sign back in
  if (!status.configured && accountEmail) return { kind: 'relogin', signedOut: true };
  if (!status.configured) return { kind: 'off' };
  if (!status.enabled) return { kind: 'disabled' };
  if (status.lastError) return { kind: 'error' };
  return { kind: 'ok', lastSyncAt: status.lastSyncAt ?? null };
}

/** Secret Key fully hidden: it is base64, so even a '-' is key material. Fixed length hides the length too. */
export const maskSecretKey = (key: string): string => (key ? '•'.repeat(24) : '');

export const EMERGENCY_KIT_FILENAME = 'PassVault-Emergency-Kit.txt';

/** Plain-text recovery document. Language-neutral labels (EN) so it stays usable anywhere. */
export function buildEmergencyKit(secretKey: string, accountId: string | null | undefined, dateStr: string): string {
  const lines = [
    'PASSVAULT EMERGENCY KIT',
    '=======================',
    '',
    `Date: ${dateStr}`,
    ...(accountId ? [`Account ID: ${accountId}`] : []),
    '',
    `Secret Key: ${secretKey}`,
    '',
    'Master password: ______________________ (write it here by hand, keep this paper safe)',
    '',
    'HOW TO USE / NASIL KULLANILIR',
    '- The Secret Key AND your master password are both required to recover your vault.',
    '  Kasanizi kurtarmak icin Gizli Anahtar VE ana parola birlikte gerekir.',
    '- Print this page and store it offline (safe, drawer). Do not keep it digitally.',
    '  Bu sayfayi yazdirip cevrimdisi saklayin (kasa, cekmece).',
    '- Never store the master password digitally next to this file.',
    '  Ana parolayi bu dosyayla birlikte dijital ortamda saklamayin.',
    '- After printing, delete the downloaded file.',
    '  Yazdirdiktan sonra indirilen dosyayi silin.',
    '',
  ];
  return lines.join('\n');
}

/** Generator settings remembered on this device (no generated values, no secrets). */
export const GEN_PREFS_KEY = 'pv:gen';
export type GenKind = 'password' | 'passphrase' | 'pin';
export interface GenPrefs {
  kind: GenKind;
  size: Record<GenKind, number>;
  uppercase: boolean;
  digits: boolean;
  symbols: boolean;
  avoidAmbiguous: boolean;
  separator: string;
}
export const GEN_LENGTH: Record<GenKind, [min: number, max: number, def: number]> = {
  password: [8, 64, 20],
  passphrase: [3, 10, 5],
  pin: [4, 12, 6],
};
export const GEN_DEFAULTS: GenPrefs = {
  kind: 'password', size: { password: 20, passphrase: 5, pin: 6 },
  uppercase: true, digits: true, symbols: true, avoidAmbiguous: false, separator: '-',
};

/** Stored prefs, each value checked and clamped; anything odd falls back to its default. */
export function parseGenPrefs(raw: string | null): GenPrefs {
  let v: Partial<Record<keyof GenPrefs, unknown>> = {};
  try { v = raw ? (JSON.parse(raw) as typeof v) : {}; } catch { /* corrupt: defaults */ }
  if (!v || typeof v !== 'object') v = {};
  const bool = (x: unknown, d: boolean) => (typeof x === 'boolean' ? x : d);
  const sizes = (v.size && typeof v.size === 'object' ? v.size : {}) as Record<string, unknown>;
  const size = { ...GEN_DEFAULTS.size };
  for (const k of Object.keys(GEN_LENGTH) as GenKind[]) {
    const n = sizes[k];
    const [min, max] = GEN_LENGTH[k];
    if (typeof n === 'number' && Number.isFinite(n)) size[k] = Math.min(max, Math.max(min, Math.round(n)));
  }
  return {
    kind: v.kind === 'passphrase' || v.kind === 'pin' || v.kind === 'password' ? v.kind : GEN_DEFAULTS.kind,
    size,
    uppercase: bool(v.uppercase, GEN_DEFAULTS.uppercase),
    digits: bool(v.digits, GEN_DEFAULTS.digits),
    symbols: bool(v.symbols, GEN_DEFAULTS.symbols),
    avoidAmbiguous: bool(v.avoidAmbiguous, GEN_DEFAULTS.avoidAmbiguous),
    separator: typeof v.separator === 'string' && v.separator.length <= 3 ? v.separator : GEN_DEFAULTS.separator,
  };
}

/** Recent generated values, newest first, deduped, capped. Memory only: never persisted. */
export const GEN_HISTORY_MAX = 10;
export function pushHistory(history: readonly string[], value: string, max = GEN_HISTORY_MAX): string[] {
  if (!value) return [...history];
  return [value, ...history.filter((v) => v !== value)].slice(0, max);
}

/** generator.password request for a set of generator settings (the Generator screen's current choice). */
export function genRequest(p: GenPrefs): GeneratorOptions {
  const n = p.size[p.kind];
  if (p.kind === 'passphrase') return { kind: 'passphrase', words: n, separator: p.separator, uppercase: p.uppercase, digits: p.digits }; // uppercase = capitalize, digits = add one
  if (p.kind === 'pin') return { kind: 'pin', length: n };
  return { kind: 'password', length: n, uppercase: p.uppercase, digits: p.digits, symbols: p.symbols, avoidAmbiguous: p.avoidAmbiguous };
}

/**
 * The editor's generate button: the remembered settings, except a PIN field always gets a PIN and
 * any other field never does (a last-used PIN setting falls back to a password of the remembered length).
 */
export function editorGenRequest(p: GenPrefs, pinField: boolean): GeneratorOptions {
  if (pinField) return { kind: 'pin', length: p.size.pin };
  return genRequest(p.kind === 'pin' ? { ...p, kind: 'password' } : p);
}

/** Card numbers and IBANs read in groups of four ('TR33 0006 1005 …'); anything else is returned as is. Display only. */
export function groupFour(value: string): string {
  const v = value.replace(/\s+/g, '');
  if (v.length < 8 || !/^[A-Za-z0-9]+$/.test(v)) return value;
  return v.toUpperCase().replace(/(.{4})(?=.)/g, '$1 ');
}

/** Whether a field of an item is shown grouped by groupFour (card number, IBAN). */
export function isGroupedField(type: ItemType, f: Pick<Field, 'id' | 'label'>): boolean {
  return (type === 'creditCard' && (f.id === 'number' || /^(card )?number$/i.test(f.label.trim()))) || f.id === 'iban' || /^iban$/i.test(f.label.trim());
}

export type EditorKeyAction = 'save' | 'cancel' | 'arm';

/** Editor keys: Ctrl/Cmd+S saves; Esc leaves at once when nothing changed, else the first Esc only warns ('arm'). */
export function editorKeyAction(
  e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean },
  dirty: boolean,
  armed: boolean,
): EditorKeyAction | null {
  const mod = Boolean(e.ctrlKey || e.metaKey);
  if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') return 'save';
  if (e.key === 'Escape' && !mod && !e.altKey && !e.shiftKey) return !dirty || armed ? 'cancel' : 'arm';
  return null;
}

/* Search box filter tokens: 'tag:iş', 'type:kart', 'is:fav', 'is:arch'; everything else is text search. */
const TYPE_WORDS: Record<string, ItemType> = {
  login: 'login', hesap: 'login', giris: 'login', giriş: 'login',
  password: 'password', parola: 'password',
  note: 'secureNote', not: 'secureNote',
  card: 'creditCard', kart: 'creditCard',
  identity: 'identity', kimlik: 'identity',
  bank: 'bankAccount', banka: 'bankAccount',
  passkey: 'passkey',
};

export interface ParsedSearch { text: string; tag?: string; type?: ItemType; fav?: boolean; archived?: boolean; otp?: boolean }

export function parseSearch(q: string): ParsedSearch {
  const out: ParsedSearch = { text: '' };
  const words: string[] = [];
  for (const w of q.trim().split(/\s+/).filter(Boolean)) {
    const m = /^(tag|type|is|has):(.+)$/i.exec(w);
    const key = m?.[1]?.toLowerCase();
    const val = (m?.[2] ?? '').toLocaleLowerCase('tr');
    if (key === 'tag') { out.tag = val.replace(/^#/, ''); continue; }
    if (key === 'type' && TYPE_WORDS[val]) { out.type = TYPE_WORDS[val]; continue; }
    if (key === 'is' && (val === 'fav' || val === 'favorite')) { out.fav = true; continue; }
    if (key === 'is' && (val === 'arch' || val === 'archived' || val === 'arşiv')) { out.archived = true; continue; }
    if (key === 'has' && (val === '2fa' || val === 'otp' || val === 'totp')) { out.otp = true; continue; }
    words.push(w); // unknown filter words stay text
  }
  out.text = words.join(' ');
  return out;
}

/** What the lock screen says for a vault.unlock error code. */
export function unlockErrorText(e: string | undefined, tr: (k: StringKey, vars?: Record<string, string | number>) => string): string {
  const wait = /^throttled:(\d+)$/.exec(e ?? '')?.[1];
  if (wait) return tr('unlock.wait', { n: wait });
  return !e || e === 'Incorrect master password' ? tr('unlock.wrong') : e;
}

/** sessionStorage: wrong master passwords tried before the unlock that just succeeded (shown once in the list). */
export const FAILED_UNLOCKS_KEY = 'pv:failed-unlocks';

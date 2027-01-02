/**
 * Watchtower: pure, offline analysis over decrypted vault items.
 * Reports never contain plaintext passwords: only item ids and masked hints.
 */
import type { VaultItem } from '@core/models/item';
import { estimateStrength } from '@core/generator';
import { sha1Hex, type BreachChecker } from './hibp';
import { findDuplicates, type DuplicateGroup } from './duplicates';
import { computeScore } from './score';

export { computeScore };

export type IssueKind = 'weak' | 'reused' | 'unsecured' | 'missing2fa' | 'expiring' | 'breached' | 'weakPin';

export interface WatchtowerIssue {
  kind: IssueKind;
  itemId: string;
  title: string;
  /** Masked/safe description, never a plaintext secret. */
  hint: string;
  /** expiring: days left (negative = expired). */
  daysLeft?: number;
  /** weak: password length and strength label (for a translated hint) */
  len?: number;
  strength?: string;
  /** breached: times seen in breaches */
  count?: number;
}

export interface ReusedGroup {
  groupId: string;
  itemIds: string[];
  /** e.g. "###### (12 chars)" */
  hint: string;
  len?: number;
}

export interface WatchtowerReport {
  weak: WatchtowerIssue[];
  reused: ReusedGroup[];
  unsecured: WatchtowerIssue[];
  missing2fa: WatchtowerIssue[];
  expiring: WatchtowerIssue[];
  breached: WatchtowerIssue[];
  /** Guessable PINs on cards, bank accounts and other items with a PIN field. */
  weakPin: WatchtowerIssue[];
  /** Duplicate logins (not scored: a hygiene hint, not a risk). */
  duplicates: DuplicateGroup[];
  /** 0-100 health score, 100 = no issues. */
  score: number;
  /** Item counts the score was computed from (lets a view rescore a filtered report). */
  logins?: number;
  total?: number;
  /** Items whose password could not be looked up online (offline, service down): their result is unknown, not clean. */
  unchecked?: string[];
}

export interface AuditOptions {
  now?: number;
  /** Days ahead considered "expiring soon". Default 30. */
  expiryWindowDays?: number;
}

const DAY = 86_400_000;
const EXPIRY_TYPES = new Set(['creditCard', 'passport', 'driverLicense', 'license']);

const live = (items: VaultItem[]) => items.filter((i) => !i.trashed);
const logins = (items: VaultItem[]) => live(items).filter((i) => i.type === 'login');

/** First non-empty password value of an item. */
function passwordOf(item: VaultItem): string | undefined {
  for (const s of item.sections) {
    for (const f of s.fields) if (f.kind === 'password' && f.value) return f.value;
  }
  return undefined;
}

function mask(len: number): string {
  return `${'•'.repeat(6)} (${len} chars)`;
}

export function findWeak(items: VaultItem[]): WatchtowerIssue[] {
  const out: WatchtowerIssue[] = [];
  for (const it of live(items)) {
    if (it.type !== 'login' && it.type !== 'password') continue;
    const pw = passwordOf(it);
    if (!pw) continue;
    const s = estimateStrength(pw);
    if (s.score <= 1) {
      out.push({ kind: 'weak', itemId: it.id, title: it.title, hint: `${s.label} ${mask(pw.length)}`, len: pw.length, strength: s.label });
    }
  }
  return out;
}

/** A PIN anyone would try first: too short, one digit repeated, a run (1234/4321), abab, keypad column, or a 19xx/20xx year. */
export function isWeakPin(pin: string): boolean {
  const p = pin.trim();
  if (!/^\d+$/.test(p)) return false; // not a numeric PIN: out of scope
  if (p.length < 4) return true;
  if (/^(\d)\1+$/.test(p)) return true;
  const steps = new Set([...p].slice(1).map((c, i) => (Number(c) - Number(p[i]) + 10) % 10));
  if (steps.size === 1 && (steps.has(1) || steps.has(9))) return true;
  if (p.length === 4 && p[0] === p[2] && p[1] === p[3]) return true;
  if (['2580', '0852', '1004', '6969', '1122'].includes(p)) return true;
  if (p.length === 4 && /^(19|20)\d\d$/.test(p)) return true;
  return false;
}

export function findWeakPins(items: VaultItem[]): WatchtowerIssue[] {
  const out: WatchtowerIssue[] = [];
  for (const it of live(items)) {
    for (const s of it.sections) {
      for (const f of s.fields) {
        if (!f.value || !(f.id === 'pin' || /\bpin\b/i.test(f.label))) continue;
        if (isWeakPin(f.value)) {
          out.push({ kind: 'weakPin', itemId: it.id, title: it.title, hint: `PIN (${f.value.trim().length} digits)`, len: f.value.trim().length });
        }
      }
    }
  }
  return out;
}

export function findReused(items: VaultItem[]): ReusedGroup[] {
  const groups = new Map<string, { ids: string[]; len: number }>();
  for (const it of logins(items)) {
    const pw = passwordOf(it);
    if (!pw) continue;
    const key = sha1Hex(pw); // in-memory grouping key only, never exposed
    const g = groups.get(key);
    if (g) g.ids.push(it.id);
    else groups.set(key, { ids: [it.id], len: pw.length });
  }
  const out: ReusedGroup[] = [];
  let n = 0;
  for (const g of groups.values()) {
    if (g.ids.length > 1) out.push({ groupId: `reused-${++n}`, itemIds: g.ids, hint: mask(g.len), len: g.len });
  }
  return out;
}

export function findUnsecured(items: VaultItem[]): WatchtowerIssue[] {
  const out: WatchtowerIssue[] = [];
  for (const it of logins(items)) {
    if (it.uris.some((u) => /^http:\/\//i.test(u.href.trim()))) {
      out.push({ kind: 'unsecured', itemId: it.id, title: it.title, hint: 'Uses http:// (not encrypted)' });
    }
  }
  return out;
}

function hasTotp(it: VaultItem): boolean {
  if (it.totp && it.totp.trim()) return true;
  return it.sections.some((s) => s.fields.some((f) => f.kind === 'otp' && f.value.trim() !== ''));
}

export function findMissing2FA(items: VaultItem[]): WatchtowerIssue[] {
  const out: WatchtowerIssue[] = [];
  for (const it of logins(items)) {
    if (passwordOf(it) && !hasTotp(it)) {
      out.push({ kind: 'missing2fa', itemId: it.id, title: it.title, hint: 'No one-time password set up' });
    }
  }
  return out;
}

/** Parse ISO date, YYYY-MM, MM/YYYY, MM/YY, or epoch ms/s. Month-only values expire at month end. */
export function parseExpiry(value: string): number | undefined {
  const v = value.trim();
  if (!v) return undefined;
  let m = /^(\d{4})-(\d{1,2})$/.exec(v);
  if (m) return Date.UTC(+m[1]!, +m[2]!, 1) - 1; // end of that month
  m = /^(\d{1,2})\s*\/\s*(\d{2}|\d{4})$/.exec(v);
  if (m) {
    const y = m[2]!.length === 2 ? 2000 + +m[2]! : +m[2]!;
    return Date.UTC(y, +m[1]!, 1) - 1;
  }
  if (/^\d{9,13}$/.test(v)) return v.length <= 10 ? +v * 1000 : +v;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
}

export function findExpiring(items: VaultItem[], opts: AuditOptions = {}): WatchtowerIssue[] {
  const now = opts.now ?? Date.now();
  const windowMs = (opts.expiryWindowDays ?? 30) * DAY;
  const out: WatchtowerIssue[] = [];
  for (const it of live(items)) {
    for (const s of it.sections) {
      for (const f of s.fields) {
        if (f.kind !== 'date' && f.kind !== 'monthYear') continue;
        const isExpiry =
          /expir|valid\s*(until|thru|through)/i.test(f.label) ||
          (EXPIRY_TYPES.has(it.type) && !/birth|issue|dob|valid\s*from|start|purchase|order|member\s*since/i.test(f.label));
        if (!isExpiry) continue;
        const t = parseExpiry(f.value);
        if (t === undefined || t - now > windowMs) continue;
        const daysLeft = Math.floor((t - now) / DAY);
        out.push({
          kind: 'expiring', itemId: it.id, title: it.title, daysLeft,
          hint: daysLeft < 0 ? `${f.label}: expired` : `${f.label}: ${daysLeft} day(s) left`,
        });
      }
    }
  }
  return out;
}

function build(items: VaultItem[], opts: AuditOptions, breached: WatchtowerIssue[]): WatchtowerReport {
  const base = {
    weak: findWeak(items),
    reused: findReused(items),
    unsecured: findUnsecured(items),
    missing2fa: findMissing2FA(items),
    expiring: findExpiring(items, opts),
    breached,
    weakPin: findWeakPins(items),
  };
  const loginCount = logins(items).length;
  const total = live(items).length;
  return { ...base, duplicates: findDuplicates(items), score: computeScore(base, loginCount, total), logins: loginCount, total };
}

/** Offline, synchronous audit (no breach check). */
export function runAudit(items: VaultItem[], opts: AuditOptions = {}): WatchtowerReport {
  return build(items, opts, []);
}

/** Audit plus breach check via an injected checker (e.g. `checkPwned`). Failed lookups are listed in `unchecked`. */
export async function runAuditWithBreaches(
  items: VaultItem[],
  checker: BreachChecker,
  opts: AuditOptions = {},
): Promise<WatchtowerReport> {
  const breached: WatchtowerIssue[] = [];
  const cache = new Map<string, number | null>(); // null: the lookup failed
  const unchecked: string[] = [];
  for (const it of live(items)) {
    if (it.type !== 'login' && it.type !== 'password') continue;
    const pw = passwordOf(it);
    if (!pw) continue;
    let count = cache.get(pw);
    if (count === undefined) {
      try {
        count = await checker(pw);
      } catch {
        count = null;
      }
      cache.set(pw, count);
    }
    if (count === null) unchecked.push(it.id);
    else if (count > 0) {
      breached.push({ kind: 'breached', itemId: it.id, title: it.title, hint: `Seen in ${count} breach record(s)`, count });
    }
  }
  return { ...build(items, opts, breached), unchecked };
}

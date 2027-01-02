/* Pure watchtower view logic (re-exported from logic.ts). No DOM, no rpc. */
import { computeScore } from '@core/watchtower/score';

export type WatchtowerBand = 'good' | 'fair' | 'poor';
export type WatchtowerCategory = 'weak' | 'reused' | 'unsecured' | 'missing2fa' | 'expiring' | 'breached' | 'weakPin';

/** Display order: most urgent first. */
export const WATCHTOWER_ORDER: readonly WatchtowerCategory[] = [
  'breached', 'reused', 'weak', 'weakPin', 'expiring', 'unsecured', 'missing2fa',
];

export function scoreBand(score: number): WatchtowerBand {
  const s = Number.isFinite(score) ? score : 0;
  if (s >= 80) return 'good';
  if (s >= 50) return 'fair';
  return 'poor';
}

export function scoreColor(score: number): string {
  const b = scoreBand(score);
  return b === 'good' ? '#1b8a4b' : b === 'fair' ? '#b87400' : '#c62828';
}

export interface WatchtowerRow {
  itemId: string;
  title: string;
  hint: string;
  daysLeft?: number;
  len?: number;
  strength?: string;
  count?: number;
}

export interface WatchtowerSection {
  category: WatchtowerCategory;
  rows: WatchtowerRow[];
}

interface IssueLike { itemId: string; title: string; hint: string; daysLeft?: number; len?: number; strength?: string; count?: number }
export interface ReportLike {
  weak: IssueLike[];
  reused: Array<{ itemIds: string[]; hint: string; len?: number }>;
  unsecured: IssueLike[];
  missing2fa: IssueLike[];
  expiring: IssueLike[];
  breached: IssueLike[];
  /** missing in reports from older versions */
  weakPin?: IssueLike[];
}

/** Non-empty sections in display order; reused groups are flattened to one row per item. */
export function watchtowerSections(
  report: ReportLike,
  titleOf: (id: string) => string = (id) => id,
): WatchtowerSection[] {
  const out: WatchtowerSection[] = [];
  for (const category of WATCHTOWER_ORDER) {
    let rows: WatchtowerRow[];
    if (category === 'reused') {
      rows = (report.reused ?? []).flatMap((g) =>
        g.itemIds.map((id) => ({ itemId: id, title: titleOf(id), hint: g.hint, ...(g.len !== undefined ? { len: g.len } : {}) })));
    } else {
      rows = (report[category] ?? []).map((i) => {
        const r: WatchtowerRow = { itemId: i.itemId, title: i.title, hint: i.hint };
        if (i.daysLeft !== undefined) r.daysLeft = i.daysLeft;
        if (i.len !== undefined) r.len = i.len;
        if (i.strength !== undefined) r.strength = i.strength;
        if (i.count !== undefined) r.count = i.count;
        return r;
      });
    }
    if (rows.length > 0) out.push({ category, rows });
  }
  return out;
}

export type HintKey = 'wt.hint.weak' | 'wt.hint.reused' | 'wt.hint.unsecured' | 'wt.hint.missing2fa' | 'wt.hint.breached' | 'wt.hint.weakPin';

/**
 * Translatable hint of a row (the report's own `hint` is English). null = no data for it (older report):
 * the caller shows `row.hint`. `strength` is a strings key to translate and pass as {strength}.
 */
export function issueHint(category: WatchtowerCategory, row: WatchtowerRow): { key: HintKey; n: number; strength?: string } | null {
  switch (category) {
    case 'weak':
      if (row.len === undefined) return null;
      return { key: 'wt.hint.weak', n: row.len, strength: row.strength === 'Very weak' ? 'strength.veryWeak' : 'strength.weak' };
    case 'reused': return row.len === undefined ? null : { key: 'wt.hint.reused', n: row.len };
    case 'unsecured': return { key: 'wt.hint.unsecured', n: 0 };
    case 'missing2fa': return { key: 'wt.hint.missing2fa', n: 0 };
    case 'breached': return row.count === undefined ? null : { key: 'wt.hint.breached', n: row.count };
    case 'weakPin': return row.len === undefined ? null : { key: 'wt.hint.weakPin', n: row.len };
    default: return null;
  }
}

/** Total number of flagged rows (reused counts each item). */
export function issueCount(report: ReportLike): number {
  return watchtowerSections(report).reduce((n, s) => n + s.rows.length, 0);
}

/** Put the online result into a report. What could not be looked up this time keeps its earlier finding. */
export function mergeBreached<T extends { breached: Array<{ itemId: string }> }>(base: T, online: { breached: T['breached']; unchecked?: string[] }): T {
  const unknown = new Set(online.unchecked);
  return { ...base, breached: [...online.breached, ...base.breached.filter((b) => unknown.has(b.itemId))] };
}

/** Badge text for the vault button: '' for none, capped at 99+. */
export function watchtowerBadge(n: number): string {
  if (!(n > 0)) return '';
  return n > 99 ? '99+' : String(n);
}

/** Expiry text key + count: expired / today / in N days. */
export function expiryInfo(daysLeft: number): { key: 'wt.expired' | 'wt.expiresToday' | 'wt.expiresIn'; n: number } {
  if (daysLeft < 0) return { key: 'wt.expired', n: -daysLeft };
  if (daysLeft === 0) return { key: 'wt.expiresToday', n: 0 };
  return { key: 'wt.expiresIn', n: daysLeft };
}

/* Ignored warnings: device-local, per category, by item id. */
export const WT_IGNORE_KEY = 'pv:wt-ignore';
export type IgnoredMap = Partial<Record<WatchtowerCategory, string[]>>;

/** Parse the stored ignore list; anything malformed is dropped (never throws). */
export function parseIgnored(raw: string | null): IgnoredMap {
  let v: unknown;
  try { v = raw ? JSON.parse(raw) : null; } catch { return {}; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: IgnoredMap = {};
  for (const c of WATCHTOWER_ORDER) {
    const ids = (v as Record<string, unknown>)[c];
    if (!Array.isArray(ids)) continue;
    const ok = [...new Set(ids.filter((i): i is string => typeof i === 'string' && i.length > 0 && i.length <= 128))];
    if (ok.length) out[c] = ok.slice(0, 5000);
  }
  return out;
}

/** Add (on=true) or remove an item from a category's ignore list; returns a new map. */
export function toggleIgnored(map: IgnoredMap, category: WatchtowerCategory, itemId: string, on: boolean): IgnoredMap {
  const cur = map[category] ?? [];
  const next = on ? (cur.includes(itemId) ? cur : [...cur, itemId]) : cur.filter((i) => i !== itemId);
  const out: IgnoredMap = { ...map };
  if (next.length) out[category] = next; else delete out[category];
  return out;
}

/** The report without ignored items (reused groups keep their other items), rescored when counts are known. */
export function applyIgnored<T extends ReportLike & { score: number; logins?: number; total?: number }>(report: T, map: IgnoredMap): T {
  const hide = (c: WatchtowerCategory) => new Set(map[c] ?? []);
  const keep = <I extends { itemId: string }>(c: WatchtowerCategory, list: I[] | undefined) => {
    const h = hide(c);
    return (list ?? []).filter((i) => !h.has(i.itemId));
  };
  const hr = hide('reused');
  const out: T = {
    ...report,
    weak: keep('weak', report.weak),
    unsecured: keep('unsecured', report.unsecured),
    missing2fa: keep('missing2fa', report.missing2fa),
    expiring: keep('expiring', report.expiring),
    breached: keep('breached', report.breached),
    ...(report.weakPin ? { weakPin: keep('weakPin', report.weakPin) } : {}),
    reused: (report.reused ?? []).map((g) => ({ ...g, itemIds: g.itemIds.filter((id) => !hr.has(id)) })).filter((g) => g.itemIds.length > 0),
  };
  if (report.logins !== undefined && report.total !== undefined) out.score = computeScore(out, report.logins, report.total);
  return out;
}

/** Rows of the full report that are currently hidden, in display order. */
export function ignoredRows(
  report: ReportLike,
  map: IgnoredMap,
  titleOf?: (id: string) => string,
): Array<{ category: WatchtowerCategory; row: WatchtowerRow }> {
  return watchtowerSections(report, titleOf).flatMap((s) => {
    const h = new Set(map[s.category] ?? []);
    return s.rows.filter((r) => h.has(r.itemId)).map((row) => ({ category: s.category, row }));
  });
}

/** The ignore list without ids that are no longer in the vault; the same object when nothing changed. */
export function pruneIgnored(map: IgnoredMap, liveIds: ReadonlySet<string>): IgnoredMap {
  let changed = false;
  const out: IgnoredMap = {};
  for (const c of WATCHTOWER_ORDER) {
    const ids = map[c];
    if (!ids) continue;
    const kept = ids.filter((id) => liveIds.has(id));
    if (kept.length !== ids.length) changed = true;
    if (kept.length) out[c] = kept;
  }
  return changed ? out : map;
}

import { describe, expect, it } from 'vitest';
import {
  scoreBand, scoreColor, watchtowerSections, issueCount, mergeBreached, watchtowerBadge, expiryInfo, WATCHTOWER_ORDER, issueHint,
  parseIgnored, toggleIgnored, applyIgnored, ignoredRows, pruneIgnored,
} from './logic';
import { computeScore } from '@core/watchtower';
import { strings } from './strings';
import type { ReportLike } from './watchtower-logic';

describe('watchtower logic', () => {
  const iss = (itemId: string, extra = {}) => ({ itemId, title: `T${itemId}`, hint: 'h', ...extra });
  const report: ReportLike = {
    weak: [iss('a')], reused: [{ itemIds: ['b', 'c'], hint: 'r' }], unsecured: [],
    missing2fa: [], expiring: [iss('d', { daysLeft: 3 })], breached: [],
  };
  it('bands and colors', () => {
    expect(scoreBand(100)).toBe('good');
    expect(scoreBand(80)).toBe('good');
    expect(scoreBand(79)).toBe('fair');
    expect(scoreBand(50)).toBe('fair');
    expect(scoreBand(49)).toBe('poor');
    expect(scoreBand(NaN)).toBe('poor');
    expect(scoreColor(90)).not.toBe(scoreColor(60));
    expect(scoreColor(60)).not.toBe(scoreColor(10));
  });
  it('orders and flattens sections', () => {
    const s = watchtowerSections(report, (id) => `title-${id}`);
    expect(s.map((x) => x.category)).toEqual(['reused', 'weak', 'expiring']);
    expect(s[0]?.rows.map((r) => r.title)).toEqual(['title-b', 'title-c']);
    expect(s[2]?.rows[0]?.daysLeft).toBe(3);
    expect(WATCHTOWER_ORDER[0]).toBe('breached');
  });
  it('counts, merges, badges', () => {
    expect(issueCount(report)).toBe(4);
    const m = mergeBreached(report, { breached: [iss('z')] });
    expect(m.breached).toHaveLength(1);
    // not reachable this time: the earlier finding stays, a checked one goes
    const again = mergeBreached({ ...report, breached: [iss('y'), iss('z')] }, { breached: [], unchecked: ['z'] });
    expect(again.breached.map((b) => b.itemId)).toEqual(['z']);
    expect(issueCount(m)).toBe(5);
    expect(watchtowerBadge(0)).toBe('');
    expect(watchtowerBadge(5)).toBe('5');
    expect(watchtowerBadge(150)).toBe('99+');
  });
  it('expiry info and string keys', () => {
    expect(expiryInfo(-2)).toEqual({ key: 'wt.expired', n: 2 });
    expect(expiryInfo(0).key).toBe('wt.expiresToday');
    expect(expiryInfo(7)).toEqual({ key: 'wt.expiresIn', n: 7 });
    for (const c of WATCHTOWER_ORDER) expect(`wt.cat.${c}` in strings).toBe(true);
    for (const k of ['wt.band.good', 'wt.band.fair', 'wt.band.poor', 'wt.open', 'wt.title']) expect(k in strings).toBe(true);
  });
});

describe('translated issue hints', () => {
  const report: ReportLike = {
    weak: [{ itemId: 'w', title: 'W', hint: 'Very weak •••••• (8 chars)', len: 8, strength: 'Very weak' }],
    reused: [{ itemIds: ['a', 'b'], hint: '•••••• (12 chars)', len: 12 }],
    unsecured: [{ itemId: 'u', title: 'U', hint: 'Uses http:// (not encrypted)' }],
    missing2fa: [{ itemId: 'm', title: 'M', hint: 'No one-time password set up' }],
    expiring: [],
    breached: [{ itemId: 'x', title: 'X', hint: 'Seen in 7 breach record(s)', count: 7 }],
  };
  it('maps every category to a strings key with its number', () => {
    const hints = Object.fromEntries(watchtowerSections(report).map((s) => [s.category, issueHint(s.category, s.rows[0]!)]));
    expect(hints).toEqual({
      breached: { key: 'wt.hint.breached', n: 7 },
      weak: { key: 'wt.hint.weak', n: 8, strength: 'strength.veryWeak' },
      reused: { key: 'wt.hint.reused', n: 12 },
      unsecured: { key: 'wt.hint.unsecured', n: 0 },
      missing2fa: { key: 'wt.hint.missing2fa', n: 0 },
    });
    for (const h of Object.values(hints)) {
      expect(strings[h!.key]).toBeDefined();
      if (h!.strength) expect(strings[h!.strength as keyof typeof strings]).toBeDefined();
    }
  });
  it('falls back to the report text when a stored report has no numbers', () => {
    expect(issueHint('weak', { itemId: 'w', title: 'W', hint: 'x' })).toBeNull();
    expect(issueHint('breached', { itemId: 'w', title: 'W', hint: 'x' })).toBeNull();
  });
  it('ignore list: parse, toggle, hide, rescore, list hidden rows', () => {
    expect(parseIgnored(null)).toEqual({});
    expect(parseIgnored('{bad')).toEqual({});
    expect(parseIgnored('[1]')).toEqual({});
    expect(parseIgnored(JSON.stringify({ weak: ['a', 'a', 3, ''], nope: ['x'], reused: 'b' }))).toEqual({ weak: ['a'] });
    let m = toggleIgnored({}, 'weak', 'a', true);
    m = toggleIgnored(m, 'weak', 'a', true);
    m = toggleIgnored(m, 'reused', 'b', true);
    expect(m).toEqual({ weak: ['a'], reused: ['b'] });
    expect(parseIgnored(JSON.stringify(m))).toEqual(m);

    const iss = (itemId: string, extra = {}) => ({ itemId, title: `T${itemId}`, hint: 'h', ...extra });
    const base: ReportLike = {
      weak: [iss('a')], reused: [{ itemIds: ['b', 'c'], hint: 'r' }], unsecured: [],
      missing2fa: [], expiring: [iss('d', { daysLeft: 3 })], breached: [],
    };
    const full = { ...base, score: computeScore(base, 4, 5), logins: 4, total: 5 };
    const shown = applyIgnored(full, m);
    // weak 'a' hidden only from weak; reused group keeps 'c'
    expect(shown.weak).toEqual([]);
    expect(shown.reused).toEqual([{ itemIds: ['c'], hint: 'r' }]);
    expect(shown.expiring.map((i) => i.itemId)).toEqual(['d']);
    expect(issueCount(shown)).toBe(2);
    expect(shown.score).toBe(computeScore(shown, 4, 5));
    expect(shown.score).toBeGreaterThan(full.score);
    // ignoring 'a' under another category hides nothing
    expect(issueCount(applyIgnored(full, { missing2fa: ['a'] }))).toBe(issueCount(full));
    // older report without counts keeps its score
    expect(applyIgnored({ ...base, score: 42 }, m).score).toBe(42);
    expect(ignoredRows(full, m).map((x) => `${x.category}:${x.row.itemId}`)).toEqual(['reused:b', 'weak:a']);

    m = toggleIgnored(toggleIgnored(m, 'weak', 'a', false), 'reused', 'b', false);
    expect(m).toEqual({});
    expect(applyIgnored(full, m)).toEqual(full);
  });
});

describe('pruneIgnored', () => {
  it('drops ids no longer in the vault and keeps the same object when nothing changes', () => {
    const m = { weak: ['a', 'gone'], reused: ['gone'], missing2fa: ['b'] };
    expect(pruneIgnored(m, new Set(['a', 'b']))).toEqual({ weak: ['a'], missing2fa: ['b'] });
    const same = { weak: ['a'] };
    expect(pruneIgnored(same, new Set(['a', 'b']))).toBe(same);
    expect(pruneIgnored({}, new Set())).toEqual({});
  });
});

/* Health score, kept dependency-free so views can rescore a filtered report cheaply. */

export interface ScoreInput {
  breached: unknown[];
  weak: unknown[];
  reused: Array<{ itemIds: string[] }>;
  unsecured: unknown[];
  missing2fa: unknown[];
  expiring: unknown[];
  weakPin?: unknown[];
}

/** Health score: each category subtracts a weight proportional to the share of affected items. */
export function computeScore(r: ScoreInput, loginCount: number, totalCount: number): number {
  // no logins at all but weak 'password' items: all of them count
  const frac = (n: number, d: number) => (n <= 0 ? 0 : d <= 0 ? 1 : Math.min(1, n / d));
  const reusedCount = r.reused.reduce((a, g) => a + g.itemIds.length, 0);
  const penalty =
    30 * frac(r.breached.length, loginCount) +
    25 * frac(r.weak.length, loginCount) +
    20 * frac(reusedCount, loginCount) +
    10 * frac(r.unsecured.length, loginCount) +
    8 * frac(r.missing2fa.length, loginCount) +
    7 * frac(r.expiring.length, totalCount) +
    5 * frac(r.weakPin?.length ?? 0, totalCount);
  return Math.max(0, Math.min(100, Math.round(100 - penalty)));
}

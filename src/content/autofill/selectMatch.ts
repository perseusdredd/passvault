/**
 * Pure <select> option matching for card/identity autofill: pick the option
 * index for a profile value by option value or visible text. -1 = leave as is.
 */
import type { FieldRole } from './detect';

export interface OptionLike { value: string; text: string }

/** lowercase, diacritics stripped (Türkiye -> turkiye, İ/ı -> i), spaces collapsed. */
export const normOpt = (s: string): string =>
  s.replace(/[İı]/g, 'i').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();

const leadNum = (s: string): number | null => {
  const m = /^\d+/.exec(s);
  return m ? Number(m[0]) : null;
};

// 3-letter prefixes, EN + TR; the shared ones (mar, may) mean the same month in both.
const MONTHS = [
  ['jan', 'oca'], ['feb', 'sub'], ['mar'], ['apr', 'nis'], ['may'], ['jun', 'haz'],
  ['jul', 'tem'], ['aug', 'agu'], ['sep', 'eyl'], ['oct', 'eki'], ['nov', 'kas'], ['dec', 'ara'],
];
function monthOf(s: string): number | null {
  const n = leadNum(s);
  if (n !== null) return n;
  const i = MONTHS.findIndex((p) => p.includes(s.slice(0, 3)));
  return i < 0 ? null : i + 1;
}

/** ISO-3166 alpha-2 -> names in EN/TR, for "TR" vs "Türkiye"/"Turkey" style mismatches. */
function countryNames(code: string): string[] {
  if (!/^[a-z]{2}$/.test(code)) return [];
  const out: string[] = [];
  for (const loc of ['en', 'tr']) {
    try {
      const n = new Intl.DisplayNames([loc], { type: 'region' }).of(code.toUpperCase());
      if (n && n.toUpperCase() !== code.toUpperCase()) out.push(normOpt(n));
    } catch { /* no ICU data */ }
  }
  return out;
}

export function pickOption(options: readonly OptionLike[], role: FieldRole, value: string): number {
  const want = normOpt(value);
  if (!want) return -1;
  const opts = options.map((o) => ({ v: normOpt(o.value), t: normOpt(o.text) }));
  const find = (pred: (o: { v: string; t: string }) => boolean) => opts.findIndex(pred);

  let i = find((o) => o.v === want || o.t === want);
  if (i >= 0) return i;

  if (role === 'ccExpMonth') {
    const m = monthOf(want);
    return m === null ? -1 : find((o) => monthOf(o.v) === m || monthOf(o.t) === m);
  }
  if (role === 'ccExpYear') {
    const y = want.length === 2 ? `20${want}` : want;
    return find((o) => [o.v, o.t].some((s) => s === y || s === y.slice(2)));
  }
  if (role === 'country') {
    const wantNames = countryNames(want);
    i = find((o) => wantNames.includes(o.t) || countryNames(o.v).includes(want));
    if (i >= 0) return i;
  }
  // last resort: exactly one option whose text starts with the value ("Istanbul" -> "İstanbul (34)")
  const pre = opts.flatMap((o, k) => (o.t.startsWith(want) ? [k] : []));
  return pre.length === 1 ? pre[0]! : -1;
}

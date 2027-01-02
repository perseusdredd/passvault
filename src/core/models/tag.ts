/**
 * Tags as stored: trimmed, lower case, unique. Comma separates, so an imported "Work, Home" folder gives two.
 * "İş".toLowerCase() leaves an invisible combining dot behind the i; it is dropped so typed and stored tags match.
 */
export function parseTags(raw: string | readonly string[]): string[] {
  const all = (typeof raw === 'string' ? [raw] : raw).join(',').split(',');
  return [...new Set(all.map((t) => t.trim().toLowerCase().replace(/i\u0307/g, 'i')).filter(Boolean))];
}

/** Search form of a string: no accents, Turkish dotted/dotless i folded, lower case ("İstanbul", "IŞIK" -> "istanbul", "isik"). */
export function foldSearch(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/ı/g, 'i').replace(/I/g, 'i').toLowerCase();
}

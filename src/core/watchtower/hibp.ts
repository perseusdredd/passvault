/**
 * HaveIBeenPwned Pwned Passwords check using the k-anonymity range API.
 * Only the first 5 hex chars of the SHA-1 are ever sent; the password and the
 * full hash never leave this function.
 */
import { sha1 } from '@noble/hashes/sha1';
import { bytesToHex } from '@noble/hashes/utils';

export type FetchFn = (input: string, init?: { headers?: Record<string, string> }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

export const HIBP_RANGE_URL = 'https://api.pwnedpasswords.com/range/';

/** Uppercase hex SHA-1 of the UTF-8 password. */
export function sha1Hex(password: string): string {
  return bytesToHex(sha1(new TextEncoder().encode(password))).toUpperCase();
}

/** Parse a range response body ("SUFFIX:COUNT" lines) and return the count for `suffix`. */
export function parseRange(body: string, suffix: string): number {
  const want = suffix.toUpperCase();
  for (const line of body.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    if (line.slice(0, idx).trim().toUpperCase() === want) {
      const n = Number.parseInt(line.slice(idx + 1).trim(), 10);
      return Number.isFinite(n) ? n : 0;
    }
  }
  return 0;
}

/** Times `password` appears in known breaches (0 = not found). */
export async function checkPwned(
  password: string,
  fetchFn: FetchFn = globalThis.fetch as unknown as FetchFn,
  /** another endpoint with the same API, e.g. the PassVault server's same-origin proxy for the web app */
  rangeUrl: string = HIBP_RANGE_URL,
): Promise<number> {
  const hash = sha1Hex(password);
  const prefix = hash.slice(0, 5);
  const suffix = hash.slice(5);
  let res = await fetchFn(rangeUrl + prefix, { headers: { 'Add-Padding': 'true' } });
  // our server allows 300 lookups a minute: a large vault waits for the next minute instead of giving up
  for (let i = 0; i < 7 && res.status === 429; i++) {
    await new Promise((r) => setTimeout(r, 10_000));
    res = await fetchFn(rangeUrl + prefix, { headers: { 'Add-Padding': 'true' } });
  }
  if (!res.ok) throw new Error(`HIBP request failed (${res.status})`);
  return parseRange(await res.text(), suffix);
}

/** Injectable breach checker: password -> breach count. */
export type BreachChecker = (password: string) => Promise<number>;

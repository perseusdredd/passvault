/**
 * Same-origin proxy for the Pwned Passwords range API, for the web app (its CSP allows only 'self').
 * k-anonymity is kept: only the 5-hex SHA-1 prefix the client sends is forwarded; nothing is logged.
 */
export const HIBP_UPSTREAM = 'https://api.pwnedpasswords.com/range/';
const PREFIX = /^[0-9A-F]{5}$/;
const TTL_MS = 60 * 60_000;
/** padded range bodies are 40-75 KB each: cap the cache by size, not count */
const MAX_CACHE_BYTES = 16 * 1024 * 1024;

export type UpstreamFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export function createHibpProxy(fetchFn: UpstreamFetch = fetch as unknown as UpstreamFetch, now: () => number = Date.now, maxBytes = MAX_CACHE_BYTES) {
  const cache = new Map<string, { body: string; at: number }>();
  let bytes = 0;
  /** body for a valid prefix; null = bad prefix; throws when the upstream fails */
  return async function range(rawPrefix: string): Promise<string | null> {
    const prefix = rawPrefix.toUpperCase();
    if (!PREFIX.test(prefix)) return null;
    const hit = cache.get(prefix);
    if (hit && now() - hit.at < TTL_MS) return hit.body;
    const res = await fetchFn(HIBP_UPSTREAM + prefix, { headers: { 'Add-Padding': 'true', 'User-Agent': 'PassVault-server' }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`upstream ${res.status}`);
    const body = await res.text();
    const old = cache.get(prefix);
    if (old) { bytes -= old.body.length; cache.delete(prefix); }
    cache.set(prefix, { body, at: now() });
    bytes += body.length;
    // evict oldest first (Map keeps insertion order) until back under budget
    for (const [k, v] of cache) {
      if (bytes <= maxBytes || k === prefix) break;
      cache.delete(k);
      bytes -= v.body.length;
    }
    return body;
  };
}

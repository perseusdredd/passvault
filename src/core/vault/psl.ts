/** Registrable-domain helper backed by the real Public Suffix List (tldts), private suffixes included. */
import { getDomain } from 'tldts';

/**
 * Registrable domain of a host (eTLD+1). Private suffixes count, so a.github.io and
 * b.github.io differ. Hosts without one (IPs, localhost, bare suffixes) are returned lowercased as-is.
 */
export function registrableDomain(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '');
  return getDomain(h, { allowPrivateDomains: true }) ?? h;
}

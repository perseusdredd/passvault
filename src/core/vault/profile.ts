/**
 * Maps a card / identity item to autofill values keyed by profile role. Pure:
 * matching is by normalized field id/label so imported (uuid-id) items work too.
 */
import type { VaultItem } from '../models/item';

export type ProfileKey =
  | 'ccName' | 'ccNumber' | 'ccExp' | 'ccExpMonth' | 'ccExpYear' | 'ccCvv'
  | 'name' | 'firstName' | 'middleName' | 'lastName' | 'email' | 'phone' | 'org'
  | 'address1' | 'address2' | 'city' | 'state' | 'zip' | 'country';

export const PROFILE_TYPES: ReadonlySet<string> = new Set(['creditCard', 'identity']);

const ALIASES: Record<string, ProfileKey> = {
  cardholder: 'ccName', cardholdername: 'ccName', nameoncard: 'ccName',
  number: 'ccNumber', cardnumber: 'ccNumber',
  expiry: 'ccExp', expirydate: 'ccExp', expiration: 'ccExp', expirationdate: 'ccExp',
  cvv: 'ccCvv', cvc: 'ccCvv', securitycode: 'ccCvv', verificationnumber: 'ccCvv',
  firstname: 'firstName', givenname: 'firstName', middlename: 'middleName',
  lastname: 'lastName', surname: 'lastName', familyname: 'lastName', fullname: 'name',
  email: 'email', emailaddress: 'email', phone: 'phone', phonenumber: 'phone', mobile: 'phone',
  company: 'org', organization: 'org', address: 'address1', address1: 'address1',
  street: 'address1', streetaddress: 'address1', address2: 'address2',
  city: 'city', state: 'state', province: 'state', region: 'state',
  zip: 'zip', zipcode: 'zip', postalcode: 'zip', postcode: 'zip', country: 'country',
};

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** "MM/YY", "MM/YYYY", "MMYY", "YYYY-MM" -> [MM, YYYY]; null when unparseable. */
export function parseExpiry(v: string): [string, string] | null {
  const t = v.trim();
  let m = /^(\d{4})[-/](\d{1,2})$|^(20\d{2})(\d{2})$/.exec(t);
  if (m && m[3]) return [m[4]!, m[3]];
  if (m) return [m[2]!.padStart(2, '0'), m[1]!];
  m = /^(\d{1,2})\s*[-/ ]?\s*(\d{2}|\d{4})$/.exec(t);
  if (!m) return null;
  const mm = m[1]!.padStart(2, '0');
  if (+mm < 1 || +mm > 12) return null;
  return [mm, m[2]!.length === 2 ? `20${m[2]}` : m[2]!];
}

export function profileValues(item: VaultItem): Partial<Record<ProfileKey, string>> {
  const out: Partial<Record<ProfileKey, string>> = {};
  if (!PROFILE_TYPES.has(item.type)) return out;
  for (const s of item.sections) {
    for (const f of s.fields) {
      const key = ALIASES[norm(f.id)] ?? ALIASES[norm(f.label)];
      if (key && f.value && !(key in out)) out[key] = f.value;
    }
  }
  if (out.ccExp) {
    const e = parseExpiry(out.ccExp);
    if (e) {
      out.ccExpMonth = e[0];
      out.ccExpYear = e[1];
      out.ccExp = `${e[0]}/${e[1].slice(2)}`;
    }
  }
  if (!out.name && (out.firstName || out.lastName)) {
    out.name = [out.firstName, out.middleName, out.lastName].filter(Boolean).join(' ');
  }
  if (!out.ccName && item.type === 'creditCard' && out.name) out.ccName = out.name;
  return out;
}

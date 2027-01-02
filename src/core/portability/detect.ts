import { parse } from './csv';
import { CSV_NOISE } from './importers';

export type DetectedFormat = '1pux' | 'bitwarden' | 'lastpass' | 'chrome' | 'keepass' | 'apple' | 'firefox' | 'generic' | 'passvault';

function detectObject(o: unknown): DetectedFormat | null {
  if (typeof o !== 'object' || o === null || Array.isArray(o)) return null;
  const r = o as Record<string, unknown>;
  if (Array.isArray(r['vaults']) || Array.isArray(r['accounts'])) return '1pux';
  if (Array.isArray(r['items'])) {
    // PassVault's own plain export has the same outer shape as Bitwarden's
    const first = r['items'][0] as { sections?: unknown; uris?: unknown } | undefined;
    return r['_warning'] === 'UNENCRYPTED EXPORT' || (Array.isArray(first?.sections) && Array.isArray(first?.uris)) ? 'passvault' : 'bitwarden';
  }
  return null;
}

export function detectFormat(input: string | object): DetectedFormat {
  if (typeof input !== 'string') return detectObject(input) ?? 'generic';
  const text = input.replace(/^﻿/, '').trimStart();
  if (text.startsWith('{')) {
    try {
      const d = detectObject(JSON.parse(text));
      if (d) return d;
    } catch { /* not JSON */ }
    return 'generic';
  }
  const header = (parse(text)[0] ?? []).map((h) => h.trim().toLowerCase());
  const has = (...n: string[]): boolean => n.every((x) => header.includes(x));
  // A format's own importer is used only when it reads every column; anything more goes to the generic one, which keeps it in the notes.
  const only = (...n: string[]): boolean => header.every((h) => n.includes(h) || CSV_NOISE.has(h));
  if (has('url', 'username', 'password', 'extra', 'name', 'grouping') && only('url', 'username', 'password', 'extra', 'name', 'grouping', 'totp')) return 'lastpass';
  // Apple Passwords / iCloud Keychain: Title,URL,Username,Password,Notes,OTPAuth (before keepass, same first columns)
  if (has('title', 'url', 'username', 'password', 'otpauth') && only('title', 'url', 'username', 'password', 'otpauth', 'notes', 'tags')) return 'apple';
  if (has('title', 'username', 'password', 'url') && only('title', 'username', 'password', 'url', 'notes', 'group', 'totp')) return 'keepass';
  // Firefox: url,username,password,httpRealm,formActionOrigin,guid,timeCreated,...
  if (has('url', 'username', 'password', 'httprealm')) return 'firefox';
  // Chrome/Edge/Brave
  if (has('name', 'url', 'username', 'password') && only('name', 'url', 'username', 'password', 'note', 'notes')) return 'chrome';
  return 'generic';
}

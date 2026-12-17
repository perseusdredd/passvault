import { parse } from './csv';

export type DetectedFormat = '1pux' | 'bitwarden' | 'lastpass' | 'chrome' | 'keepass' | 'apple' | 'firefox' | 'generic';

function detectObject(o: unknown): DetectedFormat | null {
  if (typeof o !== 'object' || o === null || Array.isArray(o)) return null;
  const r = o as Record<string, unknown>;
  if (Array.isArray(r['vaults']) || Array.isArray(r['accounts'])) return '1pux';
  if (Array.isArray(r['items'])) return 'bitwarden';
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
  if (has('url', 'username', 'password', 'extra', 'name', 'grouping')) return 'lastpass';
  // Apple Passwords / iCloud Keychain: Title,URL,Username,Password,Notes,OTPAuth (before keepass, same first columns)
  if (has('title', 'url', 'username', 'password', 'otpauth')) return 'apple';
  if (has('title', 'username', 'password', 'url')) return 'keepass';
  // Firefox: url,username,password,httpRealm,formActionOrigin,guid,timeCreated,...
  if (has('url', 'username', 'password', 'httprealm')) return 'firefox';
  if (has('name', 'url', 'username', 'password')) return 'chrome';
  return 'generic';
}

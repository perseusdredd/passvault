import type { ConsentRequest, ConsentResult } from '@/lib/consent';
import { DEFAULT_LOCALE, fmt, type Locale } from '@/lib/i18n';
import { t } from './strings';

/** Request id from the window URL (?id=...). Null when missing/blank. */
export function parseRequestId(search: string): string | null {
  const id = new URLSearchParams(search).get('id');
  return id && id.trim() ? id : null;
}

export interface ConsentView {
  title: string;
  site: string;
  origin: string;
  account: string | null;
  needsPassword: boolean;
  /** vault is locked: the password unlocks it (required) */
  locked: boolean;
  /** set when the origin host differs from rpId (parent-domain use) */
  rpNote: string | null;
}

export function formatRequest(r: ConsentRequest, locale: Locale = DEFAULT_LOCALE): ConsentView {
  let host = '';
  try { host = new URL(r.origin).hostname; } catch { /* keep empty */ }
  return {
    title: t(r.kind === 'create' ? 'titleCreate' : 'titleGet', locale),
    site: r.rpId,
    origin: r.origin,
    account: r.accountLabel?.trim() ? r.accountLabel : null,
    needsPassword: r.userVerification === 'required' || r.locked === true,
    locked: r.locked === true,
    rpNote: host && host !== r.rpId.toLowerCase() ? fmt(t('requestFrom', locale), { host }) : null,
  };
}

/**
 * Deny never carries a password and is never verified. Approve always yields
 * approved:true; a non-empty password is passed through (unmodified, never trimmed)
 * for the background to VERIFY. `verified` is only a hint (password was supplied);
 * the real UV decision is the background's. Empty password => no `password` key.
 */
export function buildResult(id: string, approved: boolean, password: string): ConsentResult {
  if (!approved) return { id, approved: false, verified: false };
  if (password.length === 0) return { id, approved: true, verified: false };
  return { id, approved: true, verified: true, password };
}

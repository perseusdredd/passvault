import { base32Decode, parseOtpauth } from '@core/totp';
import { baseDomain, itemSubtitle, siteNeverFill } from '@core/vault/store';
import type { PassVaultStore } from '@core/vault/store';
import type { Uri, VaultItem } from '@core/models/item';
import { loadSettings } from '@/background/settingsStore';

/** Decoded in ios/Shared/Autofill.swift: keep both in step. */
export interface AutofillEntry {
  id: string;
  title: string;
  user: string;
  password?: string;
  otp?: { key: string; algorithm: string; digits: number; period: number };
  /** exact: only this host; otherwise its subdomains too */
  sites: Array<{ host: string; exact: boolean }>;
}

function site(uri: Uri): AutofillEntry['sites'][number] | null {
  if (uri.match === 'never' || uri.match === 'regex') return null;
  let u: URL;
  try { u = new URL(uri.href.includes('://') ? uri.href : `https://${uri.href}`); } catch { return null; }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname) return null;
  const host = u.hostname.toLowerCase();
  if (uri.match !== 'domain') return { host, exact: true };
  const base = baseDomain(host);
  // a bare public suffix (github.io) or an IP must not cover other people's subdomains
  return { host: base, exact: baseDomain(`x.${base}`) !== base };
}

function otp(uri: string | undefined): AutofillEntry['otp'] {
  if (!uri?.trim()) return undefined;
  try {
    const p = parseOtpauth(uri);
    if (p.type !== 'totp' || p.steam) return undefined;
    return { key: btoa(String.fromCharCode(...base32Decode(p.secret))), algorithm: p.algorithm, digits: p.digits, period: p.period };
  } catch { return undefined; }
}

/** What iOS AutoFill needs from one login; null when there is nothing to fill. */
export function toEntry(it: VaultItem, neverFill: readonly string[]): AutofillEntry | null {
  if (it.type !== 'login' || it.trashed || it.archived) return null;
  const fields = it.sections.flatMap((s) => s.fields);
  const password = (fields.find((f) => f.id === 'password') ?? fields.find((f) => f.kind === 'password'))?.value;
  const code = otp(it.totp?.trim() ? it.totp : fields.find((f) => f.kind === 'otp' && f.value.trim())?.value);
  if (!password && !code) return null;
  return {
    id: it.id,
    title: it.title,
    user: itemSubtitle(it),
    ...(password ? { password } : {}),
    ...(code ? { otp: code } : {}),
    sites: it.uris.map(site).filter((s) => s !== null).filter((s) => !siteNeverFill(`https://${s.host}`, neverFill)),
  };
}

/** Hand the logins to the AutoFill extension after an unlock, a vault change and a return to the app. */
export function startAutofill(store: PassVaultStore): void {
  const { invoke } = (globalThis as unknown as { __TAURI_INTERNALS__: { invoke(cmd: string, args: object): Promise<unknown> } }).__TAURI_INTERNALS__;
  const push = async () => {
    if (store.state().state !== 'unlocked') return;
    const { neverFillSites } = await loadSettings();
    const entries: AutofillEntry[] = [];
    for (const m of await store.listItems({ type: 'login' })) {
      const it = await store.getItem(m.id);
      const e = it && toEntry(it, neverFillSites);
      if (e) entries.push(e);
    }
    await invoke('autofill_update', { entries: JSON.stringify(entries) });
  };
  let timer: number | undefined;
  let chain: Promise<void> = Promise.resolve(); // one at a time: an older list must not land last
  const schedule = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => { chain = chain.then(push).catch((e) => console.warn('autofill not updated', String(e))); }, 500);
  };
  const local = chrome.storage.local;
  const set = local.set.bind(local) as (o: Record<string, unknown>) => Promise<void>;
  local.set = (async (o: Record<string, unknown>) => { await set(o); if ('pv:blob' in o) schedule(); }) as typeof local.set;
  window.addEventListener('pv:unlocked', schedule);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(); });
}

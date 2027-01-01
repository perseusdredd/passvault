import { base32Decode, parseOtpauth } from '@core/totp';
import { baseDomain, itemSubtitle, siteNeverFill } from '@core/vault/store';
import type { PassVaultStore } from '@core/vault/store';
import type { Uri, VaultItem } from '@core/models/item';
import { fromB64url } from '@/content/passkey/b64url';
import { rpc } from '@/lib/rpc';
import { loadSettings } from '@/background/settingsStore';

/** Decoded in ios/Shared/Autofill.swift: keep both in step. */
export interface AutofillEntry {
  id: string;
  title: string;
  user: string;
  password?: string;
  otp?: { key: string; algorithm: string; digits: number; period: number };
  /** standard base64; privateKey is PKCS#8 */
  passkey?: { rpId: string; credentialId: string; userHandle: string; privateKey: string };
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

/** base64url (vault) -> standard base64 (Swift's Data) */
const std = (s: string) => btoa(String.fromCharCode(...fromB64url(s)));

/** What iOS AutoFill needs from one login or passkey; null when there is nothing to fill. */
export function toEntry(it: VaultItem, neverFill: readonly string[]): AutofillEntry | null {
  if (it.trashed || it.archived) return null;
  if (it.type === 'passkey') {
    const p = it.passkey;
    if (!p) return null;
    try {
      return { id: it.id, title: it.title || p.rpId, user: p.userName, sites: [],
        passkey: { rpId: p.rpId, credentialId: std(p.credentialId), userHandle: std(p.userHandle), privateKey: std(p.privateKey) } };
    } catch { return null; } // one damaged key must not stop the others
  }
  if (it.type !== 'login') return null;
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

/** ios/Shared/Passkey.swift NewPasskey */
export interface NewPasskey { passkey: { rpId: string; credentialId: string; userHandle: string; privateKey: string }; publicKey: string; userName: string; createdAt: number }

export function newPasskeyItem(n: NewPasskey, vaultId: string): VaultItem {
  const url = (b64: string) => b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const { rpId } = n.passkey;
  return {
    id: crypto.randomUUID(), type: 'passkey', title: n.userName ? `${rpId} — ${n.userName}` : rpId, vaultId,
    tags: [], favorite: false, archived: false, trashed: false, createdAt: n.createdAt, updatedAt: n.createdAt,
    uris: [{ href: `https://${rpId}`, match: 'domain' }], sections: [],
    passkey: {
      credentialId: url(n.passkey.credentialId), rpId, userHandle: url(n.passkey.userHandle), userName: n.userName,
      privateKey: url(n.passkey.privateKey), publicKey: url(n.publicKey), signCount: 0, createdAt: n.createdAt,
    },
  };
}

/** Passkeys made in the AutoFill extension move into the vault. The Keychain copy is dropped a round later, when the saved vault is known to hold them. */
async function takeNewPasskeys(store: PassVaultStore, invoke: (cmd: string, args?: object) => Promise<unknown>): Promise<void> {
  const fresh = JSON.parse(await invoke('new_passkeys') as string) as NewPasskey[];
  if (!fresh.length) return;
  const have = new Set<string>();
  for (const m of await store.listItems({ type: 'passkey', includeTrashed: true })) {
    const id = (await store.getItem(m.id))?.passkey?.credentialId;
    if (id) have.add(std(id));
  }
  const vaultId = (await store.listVaults())[0]?.id ?? 'default';
  for (const n of fresh) {
    if (have.has(n.passkey.credentialId)) await invoke('new_passkey_stored', { credentialId: n.passkey.credentialId });
    else await rpc('items.save', { item: newPasskeyItem(n, vaultId) }); // also schedules sync and the next round
  }
}

/** Hand the logins to the AutoFill extension after an unlock, a vault change and a return to the app. */
export function startAutofill(store: PassVaultStore): void {
  const { invoke } = (globalThis as unknown as { __TAURI_INTERNALS__: { invoke(cmd: string, args?: object): Promise<unknown> } }).__TAURI_INTERNALS__;
  const push = async () => {
    if (store.state().state !== 'unlocked') return;
    await takeNewPasskeys(store, invoke).catch((e) => console.warn('new passkeys not stored yet', String(e)));
    const { neverFillSites } = await loadSettings();
    const entries: AutofillEntry[] = [];
    for (const m of [...await store.listItems({ type: 'login' }), ...await store.listItems({ type: 'passkey' })]) {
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

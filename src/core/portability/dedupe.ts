import type { VaultItem } from '@core/models/item';
import { sha1Hex } from '@core/watchtower/hibp';

/**
 * Same-content fingerprint for import de-duplication: type, title, URLs, every field (label + value),
 * notes, TOTP, passkey and attachments. Any difference makes a different key, so an import never drops data the vault lacks.
 * Holds secrets: compute in the background only, never send or store it.
 */
export function contentKey(it: Pick<VaultItem, 'type' | 'title' | 'uris' | 'sections' | 'notes' | 'totp' | 'passkey' | 'attachments'>): string {
  const fields = it.sections
    // older imports stored the 2FA secret a second time as a field
    .flatMap((s) => s.fields.filter((f) => f.kind !== 'otp' || f.value !== it.totp).map((f) => `${f.label.trim().toLowerCase()}\u0000${f.value}`))
    .sort();
  const uris = it.uris.map((u) => u.href.trim().toLowerCase().replace(/\/+$/, '')).sort();
  const files = (it.attachments ?? []).map((a) => `${a.name}\u0000${a.size}\u0000${sha1Hex(a.dataB64)}`).sort();
  return JSON.stringify([it.type, it.title.trim().toLowerCase(), uris, fields, (it.notes ?? '').trim(), it.totp ?? '', it.passkey?.credentialId ?? '', files]);
}

import type { VaultItem } from '@core/models/item';

/**
 * Same-content fingerprint for import de-duplication: type, title, URLs, every field (label + value),
 * notes and TOTP. Any difference makes a different key, so an import never drops data the vault lacks.
 * Holds secrets: compute in the background only, never send or store it.
 */
export function contentKey(it: Pick<VaultItem, 'type' | 'title' | 'uris' | 'sections' | 'notes' | 'totp'>): string {
  const fields = it.sections
    .flatMap((s) => s.fields.map((f) => `${f.label.trim().toLowerCase()}\u0000${f.value}`))
    .sort();
  const uris = it.uris.map((u) => u.href.trim().toLowerCase().replace(/\/+$/, '')).sort();
  return JSON.stringify([it.type, it.title.trim().toLowerCase(), uris, fields, (it.notes ?? '').trim(), it.totp ?? '']);
}

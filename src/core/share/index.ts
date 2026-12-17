import type { VaultItem } from '@core/models/item';

export { encryptShare, decryptShare } from './crypto';

export interface SharePayload {
  title: string;
  fields: Array<{ label: string; value: string }>;
  totp?: string;
  notes?: string;
}

/** Only user-facing data: no ids, keys, history, passkey material or URIs. */
export function buildShareablePayload(item: VaultItem): SharePayload {
  const fields: SharePayload['fields'] = [];
  for (const s of item.sections) {
    for (const f of s.fields) {
      if (f.kind === 'file' || f.kind === 'otp' || f.kind === 'reference') continue;
      if (!f.value) continue;
      fields.push({ label: f.label, value: f.value });
    }
  }
  const out: SharePayload = { title: item.title, fields };
  if (item.totp) out.totp = item.totp;
  if (item.notes) out.notes = item.notes;
  return out;
}

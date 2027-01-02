import type { FieldKind, ItemType, VaultItem } from '@core/models/item';
import { itemOtp } from '@core/vault/store';

export { encryptShare, decryptShare } from './crypto';

export interface SharePayload {
  title: string;
  /** absent in payloads from older app versions, as are `kind`, `concealed` and `id` */
  type?: ItemType;
  fields: Array<{ label: string; value: string; kind?: FieldKind; concealed?: boolean; /** template fields only ("number", "cvv"): autofill knows them by it */ id?: string }>;
  totp?: string;
  notes?: string;
}

export const TEMPLATE_ID = /^[A-Za-z]{1,32}$/;

/** Only user-facing data: no item or random field ids, keys, history, passkey material or URIs. */
export function buildShareablePayload(item: VaultItem): SharePayload {
  const fields: SharePayload['fields'] = [];
  for (const s of item.sections) {
    for (const f of s.fields) {
      if (f.kind === 'file' || f.kind === 'otp' || f.kind === 'reference') continue;
      if (!f.value) continue;
      fields.push({ label: f.label, value: f.value, kind: f.kind, ...(f.concealed ? { concealed: true } : {}), ...(TEMPLATE_ID.test(f.id) ? { id: f.id } : {}) });
    }
  }
  const out: SharePayload = { title: item.title, type: item.type, fields };
  const totp = itemOtp(item);
  if (totp) out.totp = totp;
  if (item.notes) out.notes = item.notes;
  return out;
}

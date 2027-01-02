/**
 * Account-to-account share helpers (pure). The payload is sealed with hybridSealTo
 * by the background handlers; the recipient turns it back into a draft item.
 */
import type { Field, FieldKind, ItemType, VaultItem } from '@core/models/item';
import { buildShareablePayload, TEMPLATE_ID, type SharePayload } from './index';

/** Context bound inside the sealed payload (H-A3): who it is from/for, a unique id and a timestamp. */
export interface ShareMeta {
  from: string;
  to: string;
  shareId: string;
  ts: number;
}

/** Sealed account-share payload: `{ v:1, meta, data }`. */
export interface AccountSharePayload {
  v: 1;
  meta: ShareMeta;
  data: SharePayload;
}

const MAX_FIELDS = 200;
const MAX_STR = 100_000;
const MAX_META_STR = 512;
/** overall cap on the serialized payload */
export const MAX_PAYLOAD_BYTES = 1_000_000;
// what a received item may be; anything else falls back to the guess below (a passkey or file has no data here)
const TYPES: ReadonlySet<unknown> = new Set<ItemType>(['login', 'password', 'secureNote', 'creditCard', 'identity', 'bankAccount', 'apiCredential', 'sshKey', 'database', 'license', 'wirelessRouter', 'medicalRecord', 'passport', 'driverLicense', 'ssn', 'emailAccount', 'server']);
const KINDS: ReadonlySet<unknown> = new Set<FieldKind>(['text', 'password', 'email', 'url', 'date', 'monthYear', 'phone', 'number', 'address']);
/** older payloads say nothing about secrecy */
const SECRET_LABEL = /pass|pin\b|secret|token|cvv|cvc|private|key/i;

export function buildSharePayload(item: VaultItem, meta: ShareMeta): AccountSharePayload {
  return {
    v: 1,
    meta: { from: meta.from, to: meta.to, shareId: meta.shareId, ts: meta.ts },
    data: buildShareablePayload(item),
  };
}

function parseMeta(raw: unknown): ShareMeta | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  const { from, to, shareId, ts } = m;
  if (typeof from !== 'string' || !from || from.length > MAX_META_STR) return null;
  if (typeof to !== 'string' || !to || to.length > MAX_META_STR) return null;
  if (typeof shareId !== 'string' || !shareId || shareId.length > MAX_META_STR) return null;
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts < 0) return null;
  return { from, to, shareId, ts };
}

function parseData(raw: unknown): SharePayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.title !== 'string' || r.title.length > MAX_STR) return null;
  if (!Array.isArray(r.fields) || r.fields.length > MAX_FIELDS) return null;
  const fields: SharePayload['fields'] = [];
  for (const f of r.fields) {
    const o = f as Record<string, unknown> | null;
    if (!o || typeof o.label !== 'string' || typeof o.value !== 'string') return null;
    if (o.label.length > MAX_STR || o.value.length > MAX_STR) return null;
    fields.push({
      label: o.label, value: o.value,
      ...(KINDS.has(o.kind) ? { kind: o.kind as FieldKind } : {}), ...(o.concealed === true ? { concealed: true } : {}),
      ...(typeof o.id === 'string' && TEMPLATE_ID.test(o.id) ? { id: o.id } : {}),
    });
  }
  const out: SharePayload = { title: r.title, ...(TYPES.has(r.type) ? { type: r.type as ItemType } : {}), fields };
  if (typeof r.totp === 'string' && r.totp.length <= MAX_STR) out.totp = r.totp;
  if (typeof r.notes === 'string' && r.notes.length <= MAX_STR) out.notes = r.notes;
  return out;
}

/** Validate untrusted decrypted JSON; returns null when it is not a well-formed v1 share payload. */
export function parseSharePayload(raw: unknown): { meta: ShareMeta; data: SharePayload } | null {
  if (!raw || typeof raw !== 'object') return null;
  try {
    if (JSON.stringify(raw).length > MAX_PAYLOAD_BYTES) return null;
  } catch {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return null;
  const meta = parseMeta(r.meta);
  if (!meta) return null;
  const data = parseData(r.data);
  if (!data) return null;
  return { meta, data };
}

/** Build a fresh VaultItem draft (new id; an unknown vaultId makes the store use the default vault). */
export function payloadToItem(payload: SharePayload | AccountSharePayload, vaultId: string): VaultItem {
  if ('data' in payload) payload = payload.data;
  const now = Date.now();
  const fields: Field[] = payload.fields.map((f, i) => {
    const secret = f.kind ? f.kind === 'password' || !!f.concealed : SECRET_LABEL.test(f.label);
    return {
      id: f.id && payload.fields.findIndex((x) => x.id === f.id) === i ? f.id : `f${i}`,
      label: f.label,
      kind: f.kind ?? (secret ? 'password' : 'text'),
      value: f.value,
      ...(secret ? { concealed: true } : {}),
    };
  });
  const item: VaultItem = {
    id: crypto.randomUUID(),
    type: payload.type ?? (fields.some((f) => f.kind === 'password') ? 'login' : 'secureNote'),
    title: payload.title,
    vaultId,
    tags: ['shared'],
    favorite: false,
    archived: false,
    trashed: false,
    createdAt: now,
    updatedAt: now,
    uris: [],
    sections: [{ id: 's0', fields }],
  };
  if (payload.totp) item.totp = payload.totp;
  if (payload.notes) item.notes = payload.notes;
  return item;
}

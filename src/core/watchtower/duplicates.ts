/**
 * Duplicate login detection and a lossless merge. Pure: no storage, no clock (pass `now`).
 */
import type { Field, Section, VaultItem } from '@core/models/item';
import { registrableDomain } from '@core/vault/psl';
import { sha1Hex } from './hibp';

export interface DuplicateGroup {
  groupId: string;
  /** Newest first: the first id is the item a merge keeps. */
  itemIds: string[];
  /** Shared registrable domain, e.g. "example.com". */
  domain: string;
  /** Shared username ('' when grouped by identical password). */
  username: string;
}

const allFields = (it: VaultItem): Field[] => it.sections.flatMap((s) => s.fields);
const fieldOf = (it: VaultItem, name: string) =>
  allFields(it).find((f) => f.id === name || f.label.toLowerCase() === name);

function primaryDomain(it: VaultItem): string | undefined {
  for (const u of it.uris) {
    try {
      const href = u.href.trim();
      const host = new URL(href.includes('://') ? href : `https://${href}`).hostname;
      if (host) return registrableDomain(host);
    } catch { /* not a URL: try the next one */ }
  }
  return undefined;
}

/**
 * Rule: live logins with the same registrable domain (first parseable URI) and the same
 * username (case-insensitive). Without a username, the password must match instead.
 */
export function findDuplicates(items: VaultItem[]): DuplicateGroup[] {
  const groups = new Map<string, { items: VaultItem[]; domain: string; username: string }>();
  for (const it of items) {
    if (it.trashed || it.type !== 'login') continue;
    const domain = primaryDomain(it);
    if (!domain) continue;
    const username = (fieldOf(it, 'username')?.value ?? '').trim().toLowerCase();
    const pw = fieldOf(it, 'password')?.value ?? '';
    if (!username && !pw) continue;
    const key = `${domain}\n${username ? `u:${username}` : `p:${sha1Hex(pw)}`}`; // in-memory only
    const g = groups.get(key);
    if (g) g.items.push(it);
    else groups.set(key, { items: [it], domain, username });
  }
  const out: DuplicateGroup[] = [];
  let n = 0;
  for (const g of groups.values()) {
    if (g.items.length < 2) continue;
    const ids = g.items.slice().sort((a, b) => b.updatedAt - a.updatedAt).map((i) => i.id);
    out.push({ groupId: `dup-${++n}`, itemIds: ids, domain: g.domain, username: g.username });
  }
  return out;
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Merge `others` into `keep` (the values of `keep` win). Nothing is dropped: URIs, tags and
 * attachments are unioned, distinct notes appended, and every non-empty field or TOTP of
 * another item whose value `keep` does not already hold lands in a "Merged from: <title>" section.
 * History of the others is not copied (their snapshots are sealed per item); callers trash them, not hard-delete.
 */
export function mergeItems(keep: VaultItem, others: VaultItem[], now: number): VaultItem {
  const out: VaultItem = {
    ...keep,
    uris: [...keep.uris],
    tags: [...keep.tags],
    sections: keep.sections.map((s) => ({ ...s, fields: [...s.fields] })),
  };
  const hrefs = new Set(out.uris.map((u) => norm(u.href)));
  const notes = keep.notes?.trim() ? [keep.notes.trim()] : [];
  for (const o of others) {
    if (o.id === keep.id) continue;
    for (const u of o.uris) {
      if (!hrefs.has(norm(u.href))) { hrefs.add(norm(u.href)); out.uris.push({ ...u }); }
    }
    for (const t of o.tags) if (!out.tags.includes(t)) out.tags.push(t);
    out.favorite = out.favorite || o.favorite;
    out.createdAt = Math.min(out.createdAt, o.createdAt);
    if (o.notes?.trim() && !notes.includes(o.notes.trim())) notes.push(o.notes.trim());

    const have = new Set(
      [...allFields(out).map((f) => f.value), out.totp ?? ''].filter((v) => v !== ''),
    );
    // before the fields: importers also keep the TOTP as a field, which would then pass for "already there"
    if (!out.totp?.trim() && o.totp?.trim()) { out.totp = o.totp; have.add(o.totp); }
    const extra: Field[] = [];
    for (const f of allFields(o)) {
      if (f.value === '' || have.has(f.value)) continue;
      have.add(f.value);
      extra.push({ ...f, id: `m-${o.id}-${f.id}` });
    }
    if (o.totp?.trim() && !have.has(o.totp)) {
      extra.push({ id: `m-${o.id}-totp`, label: 'One-time password', kind: 'otp', value: o.totp, concealed: true });
    }
    if (extra.length) {
      const section: Section = { id: `merged-${o.id}`, title: `Merged from: ${o.title}`, fields: extra };
      out.sections.push(section);
    }
    if (o.attachments?.length) {
      const ids = new Set((out.attachments ?? []).map((a) => a.id));
      out.attachments = [...(out.attachments ?? []), ...o.attachments.filter((a) => !ids.has(a.id))];
    }
    if (!out.faviconUrl && o.faviconUrl) out.faviconUrl = o.faviconUrl;
  }
  if (notes.length) out.notes = notes.join('\n\n');
  out.updatedAt = now;
  return out;
}

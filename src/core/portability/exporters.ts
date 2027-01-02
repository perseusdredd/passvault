import type { VaultItem } from '@core/models/item';
import { itemOtp } from '@core/vault/store';
import { serialize } from './csv';

type F = VaultItem['sections'][number]['fields'][number];

function findField(item: VaultItem, label: string): F | undefined {
  for (const s of item.sections) {
    for (const f of s.fields) if (f.label.toLowerCase() === label) return f;
  }
  return undefined;
}

/** Notes plus every field the CSV columns do not hold, as 'Label: value' lines, so nothing is dropped. */
function csvNotes(item: VaultItem, used: ReadonlyArray<F | undefined>): string {
  const extra = item.type === 'login' || item.type === 'password' ? [] : [`Type: ${item.type}`];
  const otp = itemOtp(item);
  for (const s of item.sections) {
    for (const f of s.fields) {
      if (used.includes(f) || !f.value.trim() || f.value === otp) continue; // importers keep the TOTP as a field too
      extra.push(`${s.title ? `${s.title} / ` : ''}${f.label || 'Field'}: ${f.value}`);
    }
  }
  for (const u of item.uris.slice(1)) if (u.href.trim()) extra.push(`URL: ${u.href}`);
  if (extra.length === 0) return item.notes ?? '';
  return [item.notes ?? '', ...extra].filter((x) => x !== '').join('\n');
}

export function exportCsv(items: VaultItem[]): string {
  const rows: string[][] = [['url', 'username', 'password', 'title', 'notes', 'totp']];
  for (const it of items) {
    const user = findField(it, 'username');
    const pass = findField(it, 'password');
    rows.push([
      it.uris[0]?.href ?? '',
      user?.value ?? '',
      pass?.value ?? '',
      it.title,
      csvNotes(it, [user, pass]),
      itemOtp(it) ?? '',
    ]);
  }
  return serialize(rows);
}

export function exportJson(items: VaultItem[]): string {
  return JSON.stringify(
    { _warning: 'UNENCRYPTED EXPORT', exportedAt: new Date().toISOString(), items },
    null,
    2,
  );
}

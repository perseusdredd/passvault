import { encryptExport, exportJson } from '@core/portability';
import type { VaultItem } from '@core/models/item';

/** chrome.storage.local key holding the local date (YYYY-MM-DD) of the last written backup. */
export const BACKUP_DAY_KEY = 'pv:backup-day';

export interface BackupDeps {
  store: { listItems(): Promise<Array<{ id: string }>>; getItem(id: string): Promise<VaultItem | null> };
  /** Rust `write_backup`: writes Documents\PassVault Backups\<name>, keeps the newest 7 */
  write(name: string, data: string): Promise<unknown>;
  /** local date, YYYY-MM-DD */
  today: string;
  iterations?: number;
}

/**
 * Once per local day, right after a password unlock: encrypted export (task 2 format) of every
 * non-trashed item under the master password, so the file imports with the normal importer.
 * Returns the file name written, or null when today's backup already exists.
 */
export async function runDailyBackup(masterPassword: string, d: BackupDeps): Promise<string | null> {
  const got = (await chrome.storage.local.get(BACKUP_DAY_KEY)) as Record<string, unknown>;
  if (got[BACKUP_DAY_KEY] === d.today) return null;
  const items: VaultItem[] = [];
  for (const m of await d.store.listItems()) {
    const it = await d.store.getItem(m.id);
    if (it) items.push(it);
  }
  const name = `PassVault-${d.today}.json`;
  await d.write(name, await encryptExport(exportJson(items), masterPassword, d.iterations));
  await chrome.storage.local.set({ [BACKUP_DAY_KEY]: d.today });
  return name;
}

/** Local calendar date as YYYY-MM-DD (en-CA formats that way). */
export const localDay = (now = new Date()): string => now.toLocaleDateString('en-CA');

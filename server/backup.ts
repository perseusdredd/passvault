/**
 * Daily copies of the server's JSON files to <dir>/YYYY-MM-DD/, newest `keep` days kept.
 * Async fs only, so requests are never blocked. Each copy goes to a .tmp name and is renamed,
 * so a crash mid-copy never leaves a half-written backup under the real name.
 * The stores replace their files by rename, so copying an open file always sees a whole version.
 */
import { copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';

export interface BackupOptions {
  /** files to copy; missing ones are skipped */
  files: string[];
  /** backup root, e.g. /data/backups */
  dir: string;
  /** days to keep (default 14) */
  keep?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const exists = (p: string) =>
  stat(p).then(
    () => true,
    () => false,
  );

/** Back up today if not done yet, then prune. Returns the day folder written, or null when skipped. */
export async function runBackup(opts: BackupOptions): Promise<string | null> {
  const { files, dir, keep = 14, now = Date.now, log = console.log } = opts;
  const day = dayOf(now());
  const target = join(dir, day);
  let written: string | null = null;
  if (!(await exists(target))) {
    // build in a temp folder, rename at the end: today's folder only appears when complete
    const tmp = `${target}.tmp`;
    await rm(tmp, { recursive: true, force: true });
    await mkdir(tmp, { recursive: true });
    let n = 0;
    for (const f of files) {
      if (!(await exists(f))) continue;
      await copyFile(f, join(tmp, basename(f)));
      n++;
    }
    await rename(tmp, target);
    written = target;
    log(`backup: ${day} written (${n} files)`);
  }
  const days = (await readdir(dir)).filter((d) => DAY_RE.test(d)).sort();
  for (const old of days.slice(0, Math.max(0, days.length - keep))) {
    await rm(join(dir, old), { recursive: true, force: true });
    log(`backup: pruned ${old}`);
  }
  return written;
}

/** Run now and then hourly (a day is backed up once). Errors are logged, never thrown. */
export function scheduleBackups(opts: BackupOptions, everyMs = 3600_000): () => void {
  const log = opts.log ?? console.log;
  const tick = () => void runBackup(opts).catch((e: unknown) => log(`backup failed: ${e instanceof Error ? e.message : String(e)}`));
  tick();
  const t = setInterval(tick, everyMs);
  t.unref();
  return () => clearInterval(t);
}

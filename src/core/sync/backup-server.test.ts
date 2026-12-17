import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runBackup } from '../../../server/backup';

let root: string;
let files: string[];
let dir: string;
const at = (iso: string) => () => Date.parse(iso);
const quiet = () => {};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'pv-backup-'));
  files = [join(root, 'blobs.json'), join(root, 'users.json'), join(root, 'shares.json')];
  await writeFile(files[0]!, '{"a":1}');
  await writeFile(files[1]!, '{"u":1}');
  // shares.json missing on purpose
  dir = join(root, 'backups');
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('server backup', () => {
  it('copies existing files into a dated folder once per day', async () => {
    expect(await runBackup({ files, dir, now: at('2026-12-17T01:00:00Z'), log: quiet })).toBe(join(dir, '2026-12-17'));
    expect((await readdir(join(dir, '2026-12-17'))).sort()).toEqual(['blobs.json', 'users.json']);
    expect(await readFile(join(dir, '2026-12-17', 'blobs.json'), 'utf8')).toBe('{"a":1}');

    // same day again: skipped, the first copy is kept even if the source changed
    await writeFile(files[0]!, '{"a":2}');
    expect(await runBackup({ files, dir, now: at('2026-12-17T23:00:00Z'), log: quiet })).toBeNull();
    expect(await readFile(join(dir, '2026-12-17', 'blobs.json'), 'utf8')).toBe('{"a":1}');
    // sources are never touched
    expect(await readFile(files[0]!, 'utf8')).toBe('{"a":2}');
  });

  it('keeps only the newest 14 days and ignores other folders', async () => {
    await mkdir(join(dir, 'keep-me'), { recursive: true });
    for (let d = 1; d <= 20; d++) {
      await runBackup({ files, dir, now: at(`2026-11-${String(d).padStart(2, '0')}T12:00:00Z`), log: quiet });
    }
    const left = (await readdir(dir)).sort();
    expect(left).toHaveLength(15);
    expect(left[0]).toBe('2026-11-07');
    expect(left).toContain('2026-11-20');
    expect(left).toContain('keep-me');
  });

  it('replaces a half-written temp folder from a crash', async () => {
    await mkdir(join(dir, '2026-12-17.tmp'), { recursive: true });
    await writeFile(join(dir, '2026-12-17.tmp', 'junk'), 'x');
    await runBackup({ files, dir, now: at('2026-12-17T05:00:00Z'), log: quiet });
    expect((await readdir(dir)).sort()).toEqual(['2026-12-17']);
    expect(await readdir(join(dir, '2026-12-17'))).not.toContain('junk');
  });
});

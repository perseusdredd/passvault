import { closeSync, fsyncSync, openSync, renameSync, writeFileSync } from 'node:fs';

/** Replace a JSON file so that a crash or power loss leaves either the old or the new one, never half of it. */
export function writeJson(path: string, data: unknown): void {
  const tmp = `${path}.tmp`;
  const fd = openSync(tmp, 'w');
  try {
    writeFileSync(fd, JSON.stringify(data), 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
}

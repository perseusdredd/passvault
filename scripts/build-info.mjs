// Build stamp for the UI's "Sürüm" line: package version, build date, short commit (when known).
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export function buildInfo() {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  let sha = (process.env.SOURCE_COMMIT ?? '').slice(0, 7);
  if (!sha) {
    try {
      sha = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch {
      sha = ''; // Docker build without .git
    }
  }
  return { version, date: new Date().toLocaleDateString('sv'), sha } // local YYYY-MM-DD;
}

/** Vite `define` entry. */
export const buildDefine = () => ({ __PV_BUILD__: JSON.stringify(buildInfo()) });

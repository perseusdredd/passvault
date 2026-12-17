import { describe, expect, it } from 'vitest';
import { formatBuild } from './build';

describe('build line', () => {
  it('joins version, date and commit, leaving out what is unknown', () => {
    expect(formatBuild({ version: '0.1.0', date: '2026-12-17', sha: 'bc78988' })).toBe('0.1.0 · 2026-12-17 · bc78988');
    expect(formatBuild({ version: '0.1.0', date: '2026-12-17', sha: '' })).toBe('0.1.0 · 2026-12-17');
    expect(formatBuild(null)).toBe('dev');
  });
});

import { describe, expect, it } from 'vitest';
import { LOCALES } from './i18n';
import { strings as popup } from '@/popup/strings';
import { DICT as options } from '@/options/strings';
import { DICT as consent } from '@/consent/strings';
import { FILL_DICT } from '@/background/fillTriggers';
import { SAVE_PROMPT_DICT } from '@/content/autofill/savePrompt';

const DICTS: Record<string, Record<string, Record<string, unknown>>> = {
  popup, options, consent, fillTriggers: FILL_DICT, savePrompt: SAVE_PROMPT_DICT,
};
// Same word in both languages on purpose (acronyms / formats).
const SAME_OK = new Set(['popup:kind.url', 'popup:gen.pin', 'options:exportJson', 'options:exportCsv', 'popup:keys.what.iban']);
const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join(',');

describe.each(Object.entries(DICTS))('%s strings', (name, dict) => {
  it('every key has exactly the TR and EN locales, both non-empty', () => {
    for (const [key, entry] of Object.entries(dict)) {
      expect(Object.keys(entry).sort(), `${name}:${key}`).toEqual([...LOCALES].sort());
      for (const l of LOCALES) expect(String(entry[l] ?? '').trim(), `${name}:${key}.${l}`).not.toBe('');
    }
  });

  it('TR is translated, not an EN copy', () => {
    for (const [key, entry] of Object.entries(dict)) {
      if (!SAME_OK.has(`${name}:${key}`)) expect(entry.tr, `${name}:${key}`).not.toBe(entry.en);
    }
  });

  it('TR and EN use the same {placeholders}', () => {
    for (const [key, entry] of Object.entries(dict)) {
      expect(placeholders(String(entry.tr)), `${name}:${key}`).toBe(placeholders(String(entry.en)));
    }
  });
});

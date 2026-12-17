import { describe, expect, it } from 'vitest';
import { editorGenRequest, GEN_DEFAULTS, GEN_HISTORY_MAX, genRequest, parseGenPrefs, pushHistory } from './logic';

describe('pushHistory', () => {
  it('puts newest first and moves repeats to the front', () => {
    expect(pushHistory([], 'a')).toEqual(['a']);
    expect(pushHistory(['b', 'a'], 'c')).toEqual(['c', 'b', 'a']);
    expect(pushHistory(['b', 'a'], 'a')).toEqual(['a', 'b']);
  });
  it('caps the length and ignores empty values', () => {
    let h: string[] = [];
    for (let i = 0; i < GEN_HISTORY_MAX + 5; i++) h = pushHistory(h, String(i));
    expect(h).toHaveLength(GEN_HISTORY_MAX);
    expect(h[0]).toBe(String(GEN_HISTORY_MAX + 4));
    expect(pushHistory(['x'], '')).toEqual(['x']);
  });
  it('does not mutate the input', () => {
    const h = ['a'];
    pushHistory(h, 'b');
    expect(h).toEqual(['a']);
  });
});

describe('generator prefs', () => {
  it('round-trips and clamps stored settings, defaults for anything odd', () => {
    const saved = { ...GEN_DEFAULTS, kind: 'passphrase', size: { password: 32, passphrase: 7, pin: 8 }, symbols: false, separator: '_' };
    expect(parseGenPrefs(JSON.stringify(saved))).toEqual(saved);
    expect(parseGenPrefs(null)).toEqual(GEN_DEFAULTS);
    expect(parseGenPrefs('{not json')).toEqual(GEN_DEFAULTS);
    expect(parseGenPrefs('null')).toEqual(GEN_DEFAULTS);
    const odd = parseGenPrefs(JSON.stringify({ kind: 'evil', size: { password: 9999, pin: 1, passphrase: 'x' }, uppercase: 'yes', separator: 'toolong' }));
    expect(odd).toEqual({ ...GEN_DEFAULTS, size: { password: 64, passphrase: 5, pin: 4 } });
  });
});

describe('generator requests from remembered settings', () => {
  const prefs = { ...GEN_DEFAULTS, size: { password: 28, passphrase: 7, pin: 8 }, symbols: false, avoidAmbiguous: true, separator: '.' };
  it('maps each kind', () => {
    expect(genRequest({ ...prefs, kind: 'password' })).toEqual({ kind: 'password', length: 28, uppercase: true, digits: true, symbols: false, avoidAmbiguous: true });
    expect(genRequest({ ...prefs, kind: 'passphrase' })).toEqual({ kind: 'passphrase', words: 7, separator: '.', uppercase: true, digits: true });
    expect(genRequest({ ...prefs, kind: 'pin' })).toEqual({ kind: 'pin', length: 8 });
  });
  it('editor: PIN fields get a PIN, other fields never do', () => {
    expect(editorGenRequest({ ...prefs, kind: 'passphrase' }, false)).toEqual(genRequest({ ...prefs, kind: 'passphrase' }));
    expect(editorGenRequest({ ...prefs, kind: 'pin' }, false)).toEqual(genRequest({ ...prefs, kind: 'password' }));
    expect(editorGenRequest({ ...prefs, kind: 'password' }, true)).toEqual({ kind: 'pin', length: 8 });
    // nothing remembered yet: the defaults (20-char password)
    expect(editorGenRequest(parseGenPrefs(null), false)).toMatchObject({ kind: 'password', length: 20 });
  });
});

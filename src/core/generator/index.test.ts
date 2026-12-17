import { describe, it, expect } from 'vitest';
import { generate, estimateStrength, randomInt, AMBIGUOUS } from './index';
import { EFF_LARGE } from './wordlist';

const SYMBOLS = '!@#$%^&*()-_=+[]{};:,.?/~';

describe('wordlist', () => {
  it('has 7776 unique words', () => {
    expect(EFF_LARGE.length).toBe(7776);
    expect(new Set(EFF_LARGE).size).toBe(7776);
  });
});

describe('password', () => {
  it('respects length and includes each requested class', () => {
    for (let i = 0; i < 300; i++) {
      const len = 4 + (i % 40);
      const p = generate({ kind: 'password', length: len, digits: true, symbols: true, uppercase: true });
      expect(p.length).toBe(len);
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[0-9]/);
      expect(p.split('').some((c) => SYMBOLS.includes(c))).toBe(true);
    }
  });

  it('omits disabled classes', () => {
    for (let i = 0; i < 200; i++) {
      const p = generate({ kind: 'password', length: 24, digits: false, symbols: false, uppercase: false });
      expect(p).toMatch(/^[a-z]{24}$/);
    }
  });

  it('avoidAmbiguous excludes the ambiguous set', () => {
    for (let i = 0; i < 500; i++) {
      const p = generate({ kind: 'password', length: 32, avoidAmbiguous: true });
      for (const c of AMBIGUOUS.split('')) expect(p.includes(c)).toBe(false);
      for (const c of 'il1Lo0O'.split('')) expect(p.includes(c)).toBe(false);
    }
  });
});

describe('passphrase', () => {
  it('has the right word count and separator', () => {
    const set = new Set(EFF_LARGE);
    for (let i = 0; i < 100; i++) {
      const parts = generate({ kind: 'passphrase', words: 6, separator: '.' }).split('.');
      expect(parts.length).toBe(6);
      for (const w of parts) expect(set.has(w)).toBe(true);
    }
  });

  it('supports capitalization and a digit', () => {
    const p = generate({ kind: 'passphrase', words: 4, separator: ' ', uppercase: true, digits: true });
    const parts = p.split(' ');
    expect(parts.length).toBe(4);
    for (const w of parts) expect(w.charAt(0)).toMatch(/[A-Z]/);
    expect(p.match(/[0-9]/g)?.length).toBe(1);
  });
});

describe('pin', () => {
  it('is digits only with requested length', () => {
    for (let i = 0; i < 100; i++) expect(generate({ kind: 'pin', length: 8 })).toMatch(/^[0-9]{8}$/);
  });
});

describe('uniformity', () => {
  it('randomInt(7) is roughly uniform', () => {
    const n = 70000;
    const counts = new Array<number>(7).fill(0);
    for (let i = 0; i < n; i++) counts[randomInt(7)]!++;
    const expected = n / 7;
    for (const c of counts) expect(Math.abs(c - expected) / expected).toBeLessThan(0.08);
  });

  it('pin digits are roughly uniform', () => {
    const counts = new Array<number>(10).fill(0);
    for (let i = 0; i < 1000; i++) for (const c of generate({ kind: 'pin', length: 64 }).split('')) counts[+c]!++;
    const expected = 64000 / 10;
    for (const c of counts) expect(Math.abs(c - expected) / expected).toBeLessThan(0.08);
  });
});

describe('estimateStrength', () => {
  it('longer random password scores >= shorter', () => {
    const short = estimateStrength(generate({ kind: 'password', length: 8 }));
    const long = estimateStrength(generate({ kind: 'password', length: 24 }));
    expect(long.bits).toBeGreaterThan(short.bits);
    expect(long.score).toBeGreaterThanOrEqual(short.score);
  });

  it('penalizes weak patterns', () => {
    expect(estimateStrength('').score).toBe(0);
    expect(estimateStrength('password123').score).toBeLessThanOrEqual(1);
    expect(estimateStrength('aaaaaaaaaaaa').score).toBeLessThanOrEqual(1);
    expect(estimateStrength('abcdefgh').bits).toBeLessThan(estimateStrength('qZ7#mP2x').bits);
    expect(estimateStrength(generate({ kind: 'password', length: 32 })).score).toBe(4);
  });
});

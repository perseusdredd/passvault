/**
 * PassVault generators: random password, passphrase, PIN, and strength estimate.
 * Isomorphic: uses the global Web Crypto `crypto.getRandomValues` only.
 * Never logs generated values.
 */
import type { GeneratorOptions } from '@/lib/rpc';
import { EFF_LARGE } from './wordlist';

/** Optional extras for passphrases (GeneratorOptions has no fields for these). */
export type GenerateOptions = GeneratorOptions & {
  /** Passphrase: capitalize each word. Falls back to `uppercase`. */
  capitalize?: boolean;
  /** Passphrase: append one random digit to a random word. Falls back to `digits`. */
  includeDigit?: boolean;
};

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '0123456789';
const SYMBOLS = '!@#$%^&*()-_=+[]{};:,.?/~';
export const AMBIGUOUS = 'il1Lo0OI|';

const DEFAULT_PASSWORD_LENGTH = 20;
const DEFAULT_WORDS = 5;
const DEFAULT_PIN_LENGTH = 6;

/** Uniform integer in [0, max) via rejection sampling (no modulo bias). */
export function randomInt(max: number): number {
  if (!Number.isInteger(max) || max <= 0 || max > 0x100000000) {
    throw new RangeError('randomInt: max must be an integer in 1..2^32');
  }
  if (max === 1) return 0;
  const range = 0x100000000; // 2^32
  const limit = range - (range % max); // largest multiple of max <= 2^32
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    const v = buf[0]!;
    if (v < limit) return v % max;
  }
}

function pickChar(src: string): string {
  return src.charAt(randomInt(src.length));
}

function pickWord(src: string[]): string {
  return src[randomInt(src.length)]!;
}

function shuffle<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const t = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = t;
  }
  return arr;
}

function clampInt(v: number | undefined, def: number, min: number, max: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : def;
  return Math.min(max, Math.max(min, n));
}

function generatePassword(opts: GenerateOptions): string {
  const strip = (s: string) =>
    opts.avoidAmbiguous ? s.split('').filter((c) => !AMBIGUOUS.includes(c)).join('') : s;
  const classes = [strip(LOWER)];
  if (opts.uppercase !== false) classes.push(strip(UPPER));
  if (opts.digits !== false) classes.push(strip(DIGITS));
  if (opts.symbols !== false) classes.push(strip(SYMBOLS));

  const length = clampInt(opts.length, DEFAULT_PASSWORD_LENGTH, classes.length, 256);
  const all = classes.join('');
  const chars: string[] = classes.map((c) => pickChar(c)); // one from each class
  while (chars.length < length) chars.push(pickChar(all));
  return shuffle(chars).join('');
}

function generatePassphrase(opts: GenerateOptions): string {
  const count = clampInt(opts.words, DEFAULT_WORDS, 1, 32);
  const sep = opts.separator ?? '-';
  const capitalize = opts.capitalize ?? opts.uppercase ?? false;
  const withDigit = opts.includeDigit ?? opts.digits ?? false;
  const words: string[] = [];
  for (let i = 0; i < count; i++) {
    let w = pickWord(EFF_LARGE);
    if (capitalize) w = w.charAt(0).toUpperCase() + w.slice(1);
    words.push(w);
  }
  if (withDigit) words[randomInt(count)] += pickChar(DIGITS);
  return words.join(sep);
}

function generatePin(opts: GenerateOptions): string {
  const length = clampInt(opts.length, DEFAULT_PIN_LENGTH, 1, 64);
  let out = '';
  for (let i = 0; i < length; i++) out += pickChar(DIGITS);
  return out;
}

export function generate(opts: GenerateOptions): string {
  switch (opts.kind) {
    case 'password':
      return generatePassword(opts);
    case 'passphrase':
      return generatePassphrase(opts);
    case 'pin':
      return generatePin(opts);
    default:
      throw new Error('Unknown generator kind');
  }
}

export interface Strength {
  bits: number;
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
}

const LABELS = ['Very weak', 'Weak', 'Fair', 'Strong', 'Very strong'] as const;
const COMMON = [
  'password', 'passw0rd', 'qwerty', 'letmein', 'welcome', 'admin',
  'login', 'iloveyou', 'monkey', 'dragon', 'abc123', '123456', 'football', 'baseball',
];

/**
 * Heuristic entropy estimate. Pool size comes from the character classes present;
 * each character costs log2(pool) bits, discounted for repeats and sequences
 * (abc, 321, same char again), and the whole thing is capped hard for common passwords.
 */
export function estimateStrength(password: string): Strength {
  const chars = password.split('');
  if (chars.length === 0) return { bits: 0, score: 0, label: LABELS[0] };

  let pool = 0;
  if (/[a-z]/.test(password)) pool += 26;
  if (/[A-Z]/.test(password)) pool += 26;
  if (/[0-9]/.test(password)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(password)) pool += 33;
  const perChar = Math.log2(Math.max(pool, 2));

  let bits = 0;
  const seen = new Set<string>();
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    const prev = i > 0 ? chars[i - 1]!.charCodeAt(0) : -10;
    const delta = c.charCodeAt(0) - prev;
    if (delta === 0) bits += 0.5; // immediate repeat
    else if (Math.abs(delta) === 1) bits += 1.5; // sequence step
    else if (seen.has(c)) bits += perChar * 0.5; // reuse of an earlier char
    else bits += perChar;
    seen.add(c);
  }

  const lower = password.toLowerCase();
  if (COMMON.some((w) => lower.includes(w)) || /^(.{1,3})\1+$/.test(password)) {
    bits = Math.min(bits, 20);
  }

  bits = Math.round(bits * 10) / 10;
  const score = (bits < 28 ? 0 : bits < 36 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4) as Strength['score'];
  return { bits, score, label: LABELS[score] };
}

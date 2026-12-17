import { describe, expect, it } from 'vitest';
import { pickOption, type OptionLike } from './selectMatch';

const o = (...pairs: Array<[string, string]>): OptionLike[] => pairs.map(([value, text]) => ({ value, text }));
const months = (fmt: (n: number) => [string, string]) => o(['', 'Month'], ...Array.from({ length: 12 }, (_, k) => fmt(k + 1)));
const EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const TR = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];

describe('pickOption', () => {
  it('month by number, padded or not', () => {
    expect(pickOption(months((n) => [String(n), String(n)]), 'ccExpMonth', '03')).toBe(3);
    expect(pickOption(months((n) => [String(n).padStart(2, '0'), String(n).padStart(2, '0')]), 'ccExpMonth', '3')).toBe(3);
  });
  it('month by EN / TR name and "03 - March" text', () => {
    expect(pickOption(months((n) => [EN[n - 1]!.slice(0, 3), EN[n - 1]!]), 'ccExpMonth', '08')).toBe(8);
    expect(pickOption(months((n) => [`m${n}`, TR[n - 1]!]), 'ccExpMonth', '02')).toBe(2);
    expect(pickOption(months((n) => [`m${n}`, TR[n - 1]!]), 'ccExpMonth', '12')).toBe(12);
    expect(pickOption(months((n) => [`x${n}`, `${String(n).padStart(2, '0')} - ${EN[n - 1]}`]), 'ccExpMonth', '11')).toBe(11);
  });
  it('year as 4 or 2 digits', () => {
    const four = o(['', 'Year'], ['2026', '2026'], ['2027', '2027'], ['2028', '2028']);
    const two = o(['', 'YY'], ['26', '26'], ['27', '27'], ['28', '28']);
    expect(pickOption(four, 'ccExpYear', '2028')).toBe(3);
    expect(pickOption(two, 'ccExpYear', '2028')).toBe(3);
    expect(pickOption(four, 'ccExpYear', '27')).toBe(2);
    expect(pickOption(four, 'ccExpYear', '2031')).toBe(-1);
  });
  it('country by code, name and localized name', () => {
    const byCode = o(['', 'Select'], ['DE', 'Germany'], ['TR', 'Türkiye'], ['US', 'United States']);
    expect(pickOption(byCode, 'country', 'Türkiye')).toBe(2);
    expect(pickOption(byCode, 'country', 'turkiye')).toBe(2);
    expect(pickOption(byCode, 'country', 'TR')).toBe(2);
    expect(pickOption(byCode, 'country', 'Almanya')).toBe(1); // TR name -> DE via Intl
    const byName = o(['', 'Select'], ['germany', 'Deutschland'], ['usa', 'United States']);
    expect(pickOption(byName, 'country', 'US')).toBe(2); // code -> "United States" via Intl
  });
  it('state: exact, case/diacritics-insensitive, unique prefix', () => {
    const s = o(['', '—'], ['34', 'İstanbul (34)'], ['06', 'Ankara'], ['35', 'İzmir']);
    expect(pickOption(s, 'state', 'ankara')).toBe(2);
    expect(pickOption(s, 'state', 'Istanbul')).toBe(1);
    expect(pickOption(s, 'state', '35')).toBe(3);
  });
  it('no match / ambiguous prefix / empty value -> -1', () => {
    const s = o(['n', 'New York'], ['nj', 'New Jersey']);
    expect(pickOption(s, 'state', 'New')).toBe(-1);
    expect(pickOption(s, 'state', 'Texas')).toBe(-1);
    expect(pickOption(s, 'state', '  ')).toBe(-1);
  });
});

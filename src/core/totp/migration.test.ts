import { describe, expect, it } from 'vitest';
import { generate, parseOtpauth } from './index';
import { isMigrationUri, otpauthUri, parseMigrationUri } from './migration';

// minimal protobuf writer, enough to build Google Authenticator payloads for the tests
const varint = (n: number): number[] => { const o: number[] = []; while (n > 127) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
const enc = new TextEncoder();
const bytesField = (f: number, b: Uint8Array | number[]) => [...varint((f << 3) | 2), ...varint(b.length), ...b];
const strField = (f: number, s: string) => bytesField(f, enc.encode(s));
const intField = (f: number, n: number) => [...varint(f << 3), ...varint(n)];
const otp = (o: { secret: string | number[]; name: string; issuer?: string; alg?: number; digits?: number; type?: number; counter?: number }) => [
  ...bytesField(1, typeof o.secret === 'string' ? enc.encode(o.secret) : o.secret), ...strField(2, o.name), ...(o.issuer !== undefined ? strField(3, o.issuer) : []),
  ...intField(4, o.alg ?? 1), ...intField(5, o.digits ?? 1), ...intField(6, o.type ?? 2), ...(o.counter ? intField(7, o.counter) : []),
];
const payload = (...entries: number[][]) => {
  const raw = [...entries.flatMap((e) => bytesField(1, e)), ...intField(2, 1), ...intField(3, 1), ...intField(4, 0), ...intField(5, 12345)];
  return `otpauth-migration://offline?data=${encodeURIComponent(btoa(String.fromCharCode(...raw)))}`;
};
const RFC = '12345678901234567890'; // RFC 6238 test key

describe('Google Authenticator export', () => {
  it('decodes several accounts with issuer, name and parameters', () => {
    const uri = payload(
      otp({ secret: RFC, name: 'GitHub:duru@example.com', issuer: 'GitHub' }),
      otp({ secret: RFC, name: 'me@corp.com', issuer: 'Corp', alg: 2, digits: 2 }),
      otp({ secret: RFC, name: 'Bank:me', type: 1, counter: 7 }),
    );
    expect(isMigrationUri(uri)).toBe(true);
    const list = parseMigrationUri(uri);
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({ type: 'totp', issuer: 'GitHub', label: 'duru@example.com', algorithm: 'SHA1', digits: 6, period: 30, secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' });
    expect(list[1]).toMatchObject({ issuer: 'Corp', label: 'me@corp.com', algorithm: 'SHA256', digits: 8 });
    expect(list[2]).toMatchObject({ type: 'hotp', issuer: 'Bank', label: 'me', counter: 7 });
  });

  it('round-trips through otpauth:// and yields the RFC 6238 codes', () => {
    const [p] = parseMigrationUri(payload(otp({ secret: RFC, name: 'acme:a b', issuer: 'acme', digits: 2 })));
    const back = parseOtpauth(otpauthUri(p!));
    expect(back).toMatchObject({ issuer: 'acme', label: 'a b', digits: 8, secret: p!.secret });
    expect(generate(back, 59_000)).toBe('94287082');
  });

  it('keeps a literal + in the base64 and skips unsupported entries', () => {
    // 0xfbefbe gives '++++' in base64 when 3-byte aligned; 0-2 leading bytes find that alignment. MD5 (alg 4) is not supported
    const raw = [0, 1, 2]
      .map((k) => payload(otp({ secret: [...Array(k).fill(1), 0xfb, 0xef, 0xbe, 0xfb, 0xef, 0xbe], name: 'x' }), otp({ secret: RFC, name: 'md5', alg: 4 })).replace(/%2B/g, '+'))
      .find((u) => u.includes('+'));
    expect(raw).toBeDefined();
    const list = parseMigrationUri(raw!);
    expect(list).toHaveLength(1);
    expect(list[0]!.label).toBe('x');
  });

  it('rejects other text and damaged payloads', () => {
    expect(() => parseMigrationUri('otpauth://totp/x?secret=ABC')).toThrow('notMigration');
    expect(() => parseMigrationUri('otpauth-migration://offline')).toThrow('badMigration');
    expect(() => parseMigrationUri('otpauth-migration://offline?data=%%%')).toThrow('badMigration');
    expect(() => parseMigrationUri(`otpauth-migration://offline?data=${btoa('\nÿ')}`)).toThrow('badMigration');
  });
});

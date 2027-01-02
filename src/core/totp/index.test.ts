import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, generate, now, parseOtpauth, type OtpAlgorithm, type OtpParams } from './index';

const enc = (s: string) => base32Encode(new TextEncoder().encode(s));
const SECRETS: Record<OtpAlgorithm, string> = {
  SHA1: '12345678901234567890',
  SHA256: '12345678901234567890123456789012',
  SHA512: '1234567890123456789012345678901234567890123456789012345678901234',
};

// RFC 6238 Appendix B: [unix seconds, SHA1, SHA256, SHA512]
const VECTORS: [number, string, string, string][] = [
  [59, '94287082', '46119246', '90693936'],
  [1111111109, '07081804', '68084774', '25091201'],
  [1111111111, '14050471', '67062674', '99943326'],
  [1234567890, '89005924', '91819424', '93441116'],
  [2000000000, '69279037', '90698825', '38618901'],
  [20000000000, '65353130', '77737706', '47863826'],
];

function params(alg: OtpAlgorithm): OtpParams {
  return { type: 'totp', secret: enc(SECRETS[alg]), algorithm: alg, digits: 8, period: 30, counter: 0 };
}

describe('RFC 6238 Appendix B vectors', () => {
  for (const [t, s1, s256, s512] of VECTORS) {
    it(`t=${t}`, () => {
      expect(generate(params('SHA1'), t * 1000)).toBe(s1);
      expect(generate(params('SHA256'), t * 1000)).toBe(s256);
      expect(generate(params('SHA512'), t * 1000)).toBe(s512);
    });
  }
});

describe('base32', () => {
  it('decodes RFC 4648 vectors, case-insensitive, no padding needed', () => {
    const dec = (s: string) => new TextDecoder().decode(base32Decode(s));
    expect(dec('')).toBe('');
    expect(dec('MY')).toBe('f');
    expect(dec('MZXQ====')).toBe('fo');
    expect(dec('mzxw6')).toBe('foo');
    expect(dec('MZXW6YQ')).toBe('foob');
    expect(dec('MZXW6YTB')).toBe('fooba');
    expect(dec('MZXW6YTBOI======')).toBe('foobar');
  });
  it('round-trips and rejects bad input', () => {
    expect(base32Encode(new TextEncoder().encode('foobar'))).toBe('MZXW6YTBOI');
    expect(() => base32Decode('MZ1')).toThrow();
  });
});

describe('parseOtpauth', () => {
  it('parses a full totp URI', () => {
    const p = parseOtpauth(
      'otpauth://totp/ACME%20Co:john@example.com?secret=jbsw y3dp-ehpk3pxp&issuer=ACME%20Co&algorithm=SHA256&digits=8&period=60',
    );
    expect(p).toMatchObject({
      type: 'totp',
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA256',
      digits: 8,
      period: 60,
      issuer: 'ACME Co',
      label: 'john@example.com',
    });
  });
  it('parses hotp with counter', () => {
    const p = parseOtpauth('otpauth://hotp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&counter=5');
    expect(p.type).toBe('hotp');
    expect(p.counter).toBe(5);
    // RFC 4226 Appendix D, counter 5 = 254676 (6 digits)
    expect(generate(p)).toBe('254676');
  });
  it('accepts a bare secret with defaults', () => {
    expect(parseOtpauth('jbsw y3dp ehpk 3pxp')).toMatchObject({
      type: 'totp', secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30,
    });
  });
  it('now() returns code and secondsLeft', () => {
    const r = now('otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59_000);
    expect(r.code).toBe('287082');
    expect(r.secondsLeft).toBe(1);
  });
  it('only Steam itself gets Steam codes', () => {
    const t = 1_700_000_000_000;
    const s = 'JBSWY3DPEHPK3PXP';
    const plain = now(s, t).code;
    expect(now(`otpauth://totp/GitHub:steamfan?secret=${s}&issuer=GitHub`, t).code).toBe(plain);
    expect(now(`otpauth://totp/Steam:me?secret=${s}&issuer=Steam&digits=6`, t).code).toBe(plain);
    expect(now(`steam://${s}`, t).code).toBe(now(`otpauth://totp/Steam:me?secret=${s}&issuer=Steam`, t).code);
  });
  it('steam variant yields 5 chars from the Steam alphabet', () => {
    const code = now('otpauth://totp/Steam:me?secret=JBSWY3DPEHPK3PXP&issuer=Steam', 1_700_000_000_000).code;
    expect(code).toMatch(/^[2-9BCDFGHJKMNPQRTVWXY]{5}$/);
  });
});

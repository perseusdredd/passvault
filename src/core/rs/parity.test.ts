import { describe, expect, it } from 'vitest';
import { now as tsNow } from '../totp';
import { totpNow } from './index';

// Rust TOTP must match the TS implementation (the reference) on every shape.
describe('rust core TOTP parity', () => {
  const S = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const uris = [
    S,
    `otpauth://totp/GitHub:me?secret=${S}&issuer=GitHub`,
    `otpauth://totp/x?secret=${S}&digits=8&period=60&algorithm=SHA256`,
    `otpauth://totp/x?secret=${S}&algorithm=SHA512`,
    `otpauth://hotp/x?secret=${S}&counter=7`,
    `otpauth://totp/Steam:me?secret=${S}&issuer=Steam`,
    `otpauth://totp/Steam?secret=${S}`,
    `otpauth://totp/Steam:me?secret=${S}&issuer=Steam&digits=6`,
    `otpauth://totp/SteamGrid:steamfan?secret=${S}&issuer=SteamGrid`,
    `otpauth://totp/x?secret=${S}&encoder=steam`,
    `otpauth://totp/Steam%20Guard:me?secret=${S}&digits=5`,
    `steam://${S}`,
    `otpauth://totp/a%20b?secret=${S.toLowerCase()}`,
  ];
  for (const u of uris) {
    it(u.slice(0, 50), () => {
      for (const t of [0, 59_000, 1_700_000_000_123]) expect(totpNow(u, t)).toEqual(tsNow(u, t));
    });
  }
  it('rejects the same bad inputs', () => {
    for (const u of ['otpauth://totp/x', 'otpauth://totp/x?secret=!!', `otpauth://totp/x?secret=${S}&algorithm=MD5`]) {
      expect(() => totpNow(u, 0)).toThrow();
      expect(() => tsNow(u, 0)).toThrow();
    }
  });
});

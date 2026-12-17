/**
 * Google Authenticator "Transfer accounts" QR: otpauth-migration://offline?data=<base64 protobuf>.
 * Decodes the MigrationPayload by hand (no protobuf dependency) into OtpParams + otpauth:// URIs.
 *   MigrationPayload { repeated OtpParameters otp_parameters = 1; ... }
 *   OtpParameters { bytes secret = 1; string name = 2; string issuer = 3; Algorithm algorithm = 4;
 *                   DigitCount digits = 5; OtpType type = 6; int64 counter = 7; }
 * Never logs secrets.
 */
import { base32Encode, type OtpAlgorithm, type OtpParams } from './index';

export const isMigrationUri = (text: string): boolean => /^otpauth-migration:\/\//i.test(text.trim());

class Reader {
  pos = 0;
  constructor(private readonly buf: Uint8Array) {}
  get done() { return this.pos >= this.buf.length; }
  varint(): number {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.buf.length) throw new Error('truncated');
      const b = this.buf[this.pos++]!;
      result += (b & 0x7f) * mul; // multiplication, not <<, so values past 2^31 stay exact up to 2^53
      if (!(b & 0x80)) return result;
      mul *= 128;
    }
    throw new Error('varint too long');
  }
  bytes(): Uint8Array {
    const len = this.varint();
    if (this.pos + len > this.buf.length) throw new Error('truncated');
    const out = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }
  skip(wire: number): void {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.bytes();
    else if (wire === 5) this.pos += 4;
    else throw new Error('bad wire type');
    if (this.pos > this.buf.length) throw new Error('truncated');
  }
}

const ALGORITHMS: Record<number, OtpAlgorithm | undefined> = { 0: 'SHA1', 1: 'SHA1', 2: 'SHA256', 3: 'SHA512' }; // 4 = MD5: unsupported
const DIGITS: Record<number, number | undefined> = { 0: 6, 1: 6, 2: 8 };

function parseOtp(buf: Uint8Array): OtpParams | null {
  const r = new Reader(buf);
  const text = new TextDecoder();
  let secret: Uint8Array | null = null;
  let name = '';
  let issuer = '';
  let alg = 0;
  let digits = 0;
  let type = 0;
  let counter = 0;
  while (!r.done) {
    const tag = r.varint();
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    if (field === 1 && wire === 2) secret = r.bytes();
    else if (field === 2 && wire === 2) name = text.decode(r.bytes());
    else if (field === 3 && wire === 2) issuer = text.decode(r.bytes());
    else if (field === 4 && wire === 0) alg = r.varint();
    else if (field === 5 && wire === 0) digits = r.varint();
    else if (field === 6 && wire === 0) type = r.varint();
    else if (field === 7 && wire === 0) counter = r.varint();
    else r.skip(wire);
  }
  const algorithm = ALGORITHMS[alg];
  const d = DIGITS[digits];
  if (!secret?.length || !algorithm || !d || type > 2) return null;
  // GA puts "Issuer:account" or just "account" in name
  const colon = name.indexOf(':');
  const label = (colon >= 0 && (!issuer || name.slice(0, colon).trim() === issuer) ? name.slice(colon + 1) : name).trim();
  const p: OtpParams = { type: type === 1 ? 'hotp' : 'totp', secret: base32Encode(secret), algorithm, digits: d, period: 30, counter, label };
  if (issuer.trim()) p.issuer = issuer.trim();
  else if (colon > 0) p.issuer = name.slice(0, colon).trim();
  return p;
}

/**
 * Accounts in a Google Authenticator export URI. Unsupported entries (MD5, odd digit counts) are left out.
 * Throws Error('notMigration') for another kind of text and Error('badMigration') for a damaged payload.
 */
export function parseMigrationUri(uri: string): OtpParams[] {
  const text = uri.trim();
  if (!isMigrationUri(text)) throw new Error('notMigration');
  // read data= by hand: URLSearchParams would turn a literal '+' of the base64 into a space
  const m = /[?&]data=([^&#]*)/.exec(text);
  if (!m) throw new Error('badMigration');
  let bytes: Uint8Array;
  try {
    const b64 = decodeURIComponent(m[1]!).replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/');
    bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  } catch {
    throw new Error('badMigration');
  }
  const out: OtpParams[] = [];
  try {
    const r = new Reader(bytes);
    while (!r.done) {
      const tag = r.varint();
      if (tag === (1 << 3 | 2)) {
        const p = parseOtp(r.bytes());
        if (p) out.push(p);
      } else r.skip(tag & 7);
    }
  } catch {
    throw new Error('badMigration');
  }
  return out;
}

/** otpauth:// URI for the params (what the editor's TOTP field stores). */
export function otpauthUri(p: OtpParams): string {
  const label = p.issuer ? `${p.issuer}:${p.label ?? ''}` : (p.label ?? '');
  const q = new URLSearchParams({ secret: p.secret });
  if (p.issuer) q.set('issuer', p.issuer);
  q.set('algorithm', p.algorithm);
  q.set('digits', String(p.digits));
  if (p.type === 'hotp') q.set('counter', String(p.counter));
  else q.set('period', String(p.period));
  return `otpauth://${p.type}/${encodeURIComponent(label)}?${q.toString()}`;
}

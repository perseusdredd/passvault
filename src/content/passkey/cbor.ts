/** Minimal CBOR (RFC 8949): ints, byte/text strings, arrays, maps, bool, null. */
import type { Bytes } from './b64url';

export type CborValue =
  | number | string | boolean | null | Uint8Array
  | CborValue[] | Map<CborValue, CborValue> | { [k: string]: CborValue };

function head(major: number, n: number, out: number[]): void {
  const m = major << 5;
  if (n < 24) out.push(m | n);
  else if (n < 0x100) out.push(m | 24, n);
  else if (n < 0x10000) out.push(m | 25, n >> 8, n & 0xff);
  else if (n < 0x100000000) out.push(m | 26, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
  else throw new Error('cbor: length too large');
}

function enc(v: CborValue, out: number[]): void {
  if (v === null) { out.push(0xf6); return; }
  if (typeof v === 'boolean') { out.push(v ? 0xf5 : 0xf4); return; }
  if (typeof v === 'number') {
    if (!Number.isInteger(v)) throw new Error('cbor: only integers supported');
    if (v >= 0) head(0, v, out); else head(1, -1 - v, out);
    return;
  }
  if (typeof v === 'string') {
    const b = new TextEncoder().encode(v);
    head(3, b.length, out);
    for (const x of b) out.push(x);
    return;
  }
  if (v instanceof Uint8Array) {
    head(2, v.length, out);
    for (const x of v) out.push(x);
    return;
  }
  if (Array.isArray(v)) {
    head(4, v.length, out);
    for (const x of v) enc(x, out);
    return;
  }
  const entries: Array<[CborValue, CborValue]> = v instanceof Map ? [...v.entries()] : Object.entries(v);
  head(5, entries.length, out);
  for (const [k, x] of entries) { enc(k, out); enc(x, out); }
}

export function cborEncode(v: CborValue): Bytes {
  const out: number[] = [];
  enc(v, out);
  return Uint8Array.from(out);
}

/** Decode; maps come back as Map (keys may be ints). */
export function cborDecode(data: Uint8Array): CborValue {
  let p = 0;
  const arg = (info: number): number => {
    if (info < 24) return info;
    const len = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : 0;
    if (!len) throw new Error('cbor: unsupported length encoding');
    let n = 0;
    for (let i = 0; i < len; i++) n = n * 256 + (data[p++] ?? 0);
    return n;
  };
  const read = (): CborValue => {
    const ib = data[p++];
    if (ib === undefined) throw new Error('cbor: truncated');
    const major = ib >> 5;
    const info = ib & 31;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      throw new Error('cbor: unsupported simple value');
    }
    const n = arg(info);
    switch (major) {
      case 0: return n;
      case 1: return -1 - n;
      case 2: { const b = data.slice(p, p + n); p += n; return b; }
      case 3: { const s = new TextDecoder().decode(data.slice(p, p + n)); p += n; return s; }
      case 4: { const a: CborValue[] = []; for (let i = 0; i < n; i++) a.push(read()); return a; }
      case 5: { const m = new Map<CborValue, CborValue>(); for (let i = 0; i < n; i++) { const k = read(); m.set(k, read()); } return m; }
      default: throw new Error('cbor: unsupported major type');
    }
  };
  return read();
}

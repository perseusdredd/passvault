/** base64url (RFC 4648 section 5, no padding) helpers. */
export type Bytes = Uint8Array<ArrayBuffer>;

export function toBytes(data: ArrayBuffer | ArrayBufferView): Bytes {
  if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
  const v = new Uint8Array(data.byteLength);
  v.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return v;
}

export function toB64url(data: ArrayBuffer | ArrayBufferView): string {
  const bytes = toBytes(data);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] ?? 0);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Bytes {
  let b = s.replace(/-/g, '+').replace(/_/g, '/');
  while (b.length % 4) b += '=';
  const bin = atob(b);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function fromB64urlToBuffer(s: string): ArrayBuffer {
  return fromB64url(s).buffer;
}

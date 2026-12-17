/** Rust core (core-rs) loaded synchronously from embedded bytes. */
import { initSync, totpNow as rsTotpNow } from './passvault_core.js';
import { WASM_B64 } from './wasm-bytes';

const bin = atob(WASM_B64);
const bytes = new Uint8Array(bin.length);
for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
initSync({ module: bytes });

export function totpNow(uri: string, atMs: number = Date.now()): { code: string; secondsLeft: number } {
  const r = rsTotpNow(uri, atMs);
  const out = { code: r.code, secondsLeft: r.secondsLeft };
  r.free();
  return out;
}

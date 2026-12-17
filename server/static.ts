/** Static files of the web app (web/ build) under /app/, with a strict CSP. */
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { ServerResponse } from 'node:http';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
};

// wasm-unsafe-eval: Argon2 (hash-wasm) and the TOTP core compile WebAssembly; no JS eval, no inline code.
export const WEB_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; " +
  "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/** Serve `path` (starting with /app) from `dir`. Returns false when the file does not exist. */
export async function serveWeb(res: ServerResponse, path: string, dir: string): Promise<boolean> {
  if (path === '/app') {
    res.writeHead(301, { Location: '/app/' });
    res.end();
    return true;
  }
  let rel: string;
  try {
    rel = decodeURIComponent(path.slice('/app/'.length)) || 'index.html';
  } catch {
    return false;
  }
  const root = resolve(dir);
  const file = resolve(root, rel);
  if (!file.startsWith(root + sep) || rel.includes('\0')) return false;
  let body: Buffer;
  try {
    body = await readFile(file);
  } catch {
    return false;
  }
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
    'Content-Length': body.length,
    // hashed build assets never change; everything else must revalidate so updates arrive
    'Cache-Control': rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'Content-Security-Policy': WEB_CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  });
  res.end(body);
  return true;
}

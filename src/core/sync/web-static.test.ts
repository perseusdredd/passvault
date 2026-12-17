import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, type StartedServer } from '../../../server/index';

let srv: StartedServer;
let base: string;
let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'pv-web-'));
  const web = join(root, 'web');
  await mkdir(join(web, 'assets'), { recursive: true });
  await writeFile(join(web, 'index.html'), '<!doctype html><p>app</p>');
  await writeFile(join(web, 'assets', 'a-1.js'), 'export{}');
  await writeFile(join(root, 'secret.json'), '{"no":1}');
  srv = await startServer(0, { webDir: web, serverSecret: 's' });
  base = `http://127.0.0.1:${srv.port}`;
});
afterAll(async () => {
  await srv.close();
  await rm(root, { recursive: true, force: true });
});

describe('web app static files', () => {
  it('serves index with a strict CSP and redirects /app', async () => {
    const r = await fetch(`${base}/app/`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/html');
    const csp = r.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(r.headers.get('cache-control')).toBe('no-cache');
    expect(await r.text()).toContain('app');
    const root = await fetch(`${base}/`, { redirect: 'manual' });
    expect(root.status).toBe(302);
    expect(root.headers.get('location')).toBe('/app/');
    const red = await fetch(`${base}/app`, { redirect: 'manual' });
    expect(red.status).toBe(301);
    expect(red.headers.get('location')).toBe('/app/');
  });

  it('caches hashed assets and sets the JS type', async () => {
    const r = await fetch(`${base}/app/assets/a-1.js`);
    expect(r.headers.get('content-type')).toContain('text/javascript');
    expect(r.headers.get('cache-control')).toContain('immutable');
  });

  it('never leaves the web folder', async () => {
    for (const p of ['/app/../secret.json', '/app/%2e%2e/secret.json', '/app/..%2fsecret.json', '/app/%2e%2e%5csecret.json', '/app/nope.js']) {
      const r = await fetch(base + p);
      expect([404, 400]).toContain(r.status);
      expect(await r.text()).not.toContain('"no"');
    }
  });
});

describe('security headers on every response', () => {
  it('sends nosniff always and HSTS only when enabled', async () => {
    const plain = await startServer(0, { serverSecret: 's' });
    const tls = await startServer(0, { serverSecret: 's', hsts: true });
    try {
      const a = await fetch(`http://127.0.0.1:${plain.port}/v1/auth/prelogin`, { method: 'POST', body: '{"email":"a@b.cd"}' });
      expect(a.headers.get('x-content-type-options')).toBe('nosniff');
      expect(a.headers.get('strict-transport-security')).toBeNull();
      for (const r of [
        await fetch(`http://127.0.0.1:${tls.port}/v1/auth/prelogin`, { method: 'POST', body: '{"email":"a@b.cd"}' }),
        await fetch(`http://127.0.0.1:${tls.port}/nope`),
        await fetch(`http://127.0.0.1:${tls.port}/v1/auth/prelogin`, { method: 'OPTIONS' }),
      ]) {
        expect(r.headers.get('strict-transport-security')).toBe('max-age=31536000');
        expect(r.headers.get('x-content-type-options')).toBe('nosniff');
      }
    } finally {
      await plain.close();
      await tls.close();
    }
  });
});

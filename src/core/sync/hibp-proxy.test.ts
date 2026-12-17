import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type StartedServer } from '../../../server/index';
import { checkPwned, sha1Hex } from '../watchtower/hibp';

let srv: StartedServer;
let base: string;
const upstreamCalls: string[] = [];
let upstreamDown = false;
const pw = 'password123';
const hash = sha1Hex(pw);

beforeAll(async () => {
  srv = await startServer(0, {
    serverSecret: 's',
    rateLimits: { hibpPerMin: 9 },
    hibpFetch: async (url, init) => {
      upstreamCalls.push(url);
      expect(init.headers['Add-Padding']).toBe('true');
      if (upstreamDown) return { ok: false, status: 503, text: async () => '' };
      const prefix = url.slice(-5);
      return { ok: true, status: 200, text: async () => (prefix === hash.slice(0, 5) ? `0000000000000000000000000000000000A:0\r\n${hash.slice(5)}:42\r\n` : 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF:1') };
    },
  });
  base = `http://127.0.0.1:${srv.port}`;
});
afterAll(() => srv.close());

describe('breach-check proxy', () => {
  it('answers the range API through the server, forwarding only the prefix, and caches it', async () => {
    expect(await checkPwned(pw, fetch as never, `${base}/v1/hibp/range/`)).toBe(42);
    expect(await checkPwned(pw, fetch as never, `${base}/v1/hibp/range/`)).toBe(42);
    expect(upstreamCalls).toEqual([`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`]);
    expect(await checkPwned('not-in-any-breach-xyz', fetch as never, `${base}/v1/hibp/range/`)).toBe(0);
  });

  it('refuses anything but a 5-hex prefix, other methods, upstream failures and floods', async () => {
    for (const p of ['ABCD', 'ABCDEF', 'GHIJK', '..%2F', '']) expect((await fetch(`${base}/v1/hibp/range/${p}`)).status).toBe(400);
    expect((await fetch(`${base}/v1/hibp/range/ABCDE`, { method: 'POST' })).status).toBe(405);
    upstreamDown = true;
    expect((await fetch(`${base}/v1/hibp/range/12345`)).status).toBe(502);
    upstreamDown = false;
    // limit 9/min per IP: 3 + 5 + 1 GETs above used it up (the POST is refused before counting)
    expect((await fetch(`${base}/v1/hibp/range/54321`)).status).toBe(429);
  });
});

describe('breach-check proxy cache budget', () => {
  it('keeps the cache under its byte budget, evicting the oldest prefixes', async () => {
    const { createHibpProxy } = await import('../../../server/hibp');
    const calls: string[] = [];
    const range = createHibpProxy(async (url) => { calls.push(url.slice(-5)); return { ok: true, status: 200, text: async () => 'x'.repeat(400) }; }, Date.now, 1000);
    for (const p of ['00000', '00001', '00002']) await range(p); // 1200 bytes > 1000: 00000 evicted
    await range('00002');
    await range('00001');
    expect(calls).toEqual(['00000', '00001', '00002']);
    await range('00000');
    expect(calls).toEqual(['00000', '00001', '00002', '00000']);
  });
});

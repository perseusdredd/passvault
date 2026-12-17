import { describe, it, expect } from 'vitest';
import { generateAlias, buildAliasRequest, AliasError, SIMPLELOGIN_URL, ADDY_URL, type FetchFn } from './index';

function fake(status: number, body: unknown) {
  const calls: Array<{ url: string; init: Parameters<FetchFn>[1] }> = [];
  const fn: FetchFn = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { fn, calls };
}

describe('alias request shape', () => {
  it('simplelogin: hostname query, Authentication header, note body', async () => {
    const f = fake(201, { alias: 'abc.xyz@simplelogin.com' });
    expect(await generateAlias('simplelogin', 'KEY1', 'shop.example.com', f.fn)).toBe('abc.xyz@simplelogin.com');
    expect(f.calls).toHaveLength(1);
    const c = f.calls[0]!;
    expect(c.url).toBe(`${SIMPLELOGIN_URL}?hostname=shop.example.com`);
    expect(c.init.method).toBe('POST');
    expect(c.init.redirect).toBe('error'); // never forward the key header through a redirect
    expect(c.init.headers.Authentication).toBe('KEY1');
    expect(c.init.headers.Authorization).toBeUndefined();
    expect(JSON.parse(c.init.body)).toEqual({ note: 'PassVault: shop.example.com' });
  });

  it('addy: Bearer header, shared domain, description', async () => {
    const f = fake(201, { data: { id: 'x', email: 'q1w2e3@anonaddy.me' } });
    expect(await generateAlias('addy', 'KEY2', 'example.org', f.fn)).toBe('q1w2e3@anonaddy.me');
    const c = f.calls[0]!;
    expect(c.url).toBe(ADDY_URL);
    expect(c.init.redirect).toBe('error');
    expect(c.init.headers.Authorization).toBe('Bearer KEY2');
    expect(c.init.headers['X-Requested-With']).toBe('XMLHttpRequest');
    expect(JSON.parse(c.init.body)).toEqual({ domain: 'anonaddy.me', description: 'PassVault: example.org' });
  });

  it('encodes the hostname and omits it when absent', () => {
    expect(buildAliasRequest('simplelogin', 'k', 'a b&c').url).toBe(`${SIMPLELOGIN_URL}?hostname=a%20b%26c`);
    expect(buildAliasRequest('simplelogin', 'k').url).toBe(SIMPLELOGIN_URL);
  });
});

describe('alias errors', () => {
  const code = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      expect(e).toBeInstanceOf(AliasError);
      expect((e as Error).message).not.toContain('SECRET');
      return (e as AliasError).code;
    }
    throw new Error('expected rejection');
  };

  it('maps 401/403 to unauthorized for both providers', async () => {
    expect(await code(generateAlias('simplelogin', 'SECRET', 'h', fake(401, { error: 'bad' }).fn))).toBe('unauthorized');
    expect(await code(generateAlias('addy', 'SECRET', 'h', fake(403, {}).fn))).toBe('unauthorized');
  });

  it('maps 429, 5xx, thrown fetch and bad bodies', async () => {
    expect(await code(generateAlias('addy', 'SECRET', 'h', fake(429, {}).fn))).toBe('rate-limited');
    expect(await code(generateAlias('simplelogin', 'SECRET', 'h', fake(500, {}).fn))).toBe('server-error');
    const boom: FetchFn = async () => { throw new TypeError('Failed to fetch'); };
    expect(await code(generateAlias('addy', 'SECRET', 'h', boom))).toBe('network');
    expect(await code(generateAlias('simplelogin', 'SECRET', 'h', fake(201, { alias: 'not-an-email' }).fn))).toBe('bad-response');
    expect(await code(generateAlias('addy', 'SECRET', 'h', fake(201, { alias: 'x@y.z' }).fn))).toBe('bad-response');
  });
});

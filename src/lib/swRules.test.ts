import { describe, expect, it } from 'vitest';
import { isSkipWaiting, serverDown, SKIP_WAITING, swAction, swCacheKey } from './swRules';

const O = 'https://vault.numanbayram.com';
const u = (p: string, origin = O) => new URL(p, origin);

describe('service worker rules', () => {
  it('never touches the API, the share viewer, other origins or non-GET requests', () => {
    expect(swAction('GET', u('/v1/accounts/x/blob'), O)).toBe('bypass');
    expect(swAction('POST', u('/v1/auth/login'), O)).toBe('bypass');
    expect(swAction('GET', u('/share/abc'), O)).toBe('bypass');
    expect(swAction('GET', u('/app/', 'https://evil.example'), O)).toBe('bypass');
    expect(swAction('POST', u('/app/'), O)).toBe('bypass');
    expect(swAction('GET', u('/application'), O)).toBe('bypass');
  });
  it('caches hashed assets first and the shell network first', () => {
    expect(swAction('GET', u('/app/assets/index-AbC123.js'), O)).toBe('cache-first');
    expect(swAction('GET', u('/app/'), O)).toBe('network-first');
    expect(swAction('GET', u('/app/icon-192.png'), O)).toBe('network-first');
  });
  it('opens the cached app when the server is down, but follows a login proxy\'s redirect', () => {
    expect(serverDown({ ok: false, type: 'basic' })).toBe(true);
    expect(serverDown({ ok: false, type: 'opaqueredirect' })).toBe(false);
    expect(serverDown({ ok: true, type: 'basic' })).toBe(false);
  });
  it('maps every navigation to the one index page', () => {
    expect(swCacheKey(u('/app/'), true)).toBe('/app/');
    expect(swCacheKey(u('/app/index.html'), false)).toBe('/app/');
    expect(swCacheKey(u('/app/whatever'), true)).toBe('/app/');
    expect(swCacheKey(u('/app/icon-192.png'), false)).toBe('/app/icon-192.png');
  });
});

describe('update hand-over message', () => {
  it('only the exact skip-waiting message activates a waiting worker', () => {
    expect(isSkipWaiting({ type: SKIP_WAITING })).toBe(true);
    expect(isSkipWaiting({ type: 'other' })).toBe(false);
    expect(isSkipWaiting(SKIP_WAITING)).toBe(false);
    expect(isSkipWaiting(null)).toBe(false);
  });
});

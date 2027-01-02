/** Fetch rules of the web app's service worker (web/sw.ts). Pure, so they can be tested. */
export type SwAction = 'bypass' | 'network-first' | 'cache-first';

/**
 * - API (/v1/), the share viewer and anything outside the app scope or origin: never touched.
 * - hashed build assets: cache first (their names change with every build).
 * - index / icons / manifest: network first so an update arrives, cache when offline.
 */
export function swAction(method: string, url: URL, origin: string, scope = '/app/'): SwAction {
  if (method !== 'GET' || url.origin !== origin || !url.pathname.startsWith(scope)) return 'bypass';
  if (url.pathname.startsWith(`${scope}assets/`)) return 'cache-first';
  return 'network-first';
}

/** The server is down behind its proxy (502, 404...): use the cached app. A redirect is an answer: a login proxy sends the page to its sign-in. */
export const serverDown = (res: Pick<Response, 'ok' | 'type'>): boolean => !res.ok && res.type !== 'opaqueredirect';

/** Cache key for network-first requests: every navigation inside the app serves the one index page. */
export function swCacheKey(url: URL, isNavigation: boolean, scope = '/app/'): string {
  return isNavigation || url.pathname === `${scope}index.html` ? scope : url.pathname;
}

/** Page -> waiting worker: take over now (the page reloads on controllerchange). */
export const SKIP_WAITING = 'pv:skip-waiting';
export const isSkipWaiting = (data: unknown): boolean =>
  typeof data === 'object' && data !== null && (data as { type?: unknown }).type === SKIP_WAITING;

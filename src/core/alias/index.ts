/**
 * Email alias generation (SimpleLogin / addy.io). Pure: network goes through an injected
 * FetchFn so tests never touch the network. The API key is sent only in the auth header;
 * errors carry fixed codes, never the key or the response body.
 */
export type AliasProvider = 'simplelogin' | 'addy';

export type FetchFn = (
  input: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; redirect: 'error' },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type AliasErrorCode = 'unauthorized' | 'rate-limited' | 'server-error' | 'network' | 'bad-response';

export class AliasError extends Error {
  constructor(readonly code: AliasErrorCode) {
    super(code);
    this.name = 'AliasError';
  }
}

export const SIMPLELOGIN_URL = 'https://app.simplelogin.io/api/alias/random/new';
export const ADDY_URL = 'https://app.addy.io/api/v1/aliases';
/** addy.io's shared domain, available on every plan */
export const ADDY_DOMAIN = 'anonaddy.me';

/** Build the provider request. `hostname` labels the alias so the user knows where it is used. */
export function buildAliasRequest(
  provider: AliasProvider,
  apiKey: string,
  hostname?: string,
): { url: string; init: Parameters<FetchFn>[1] } {
  const note = hostname ? `PassVault: ${hostname}` : 'PassVault';
  if (provider === 'simplelogin') {
    const q = hostname ? `?hostname=${encodeURIComponent(hostname)}` : '';
    return {
      url: SIMPLELOGIN_URL + q,
      init: {
        method: 'POST' as const,
        // a redirect would forward the custom key header to wherever it points
        redirect: 'error' as const,
        headers: { Authentication: apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ note }),
      },
    };
  }
  return {
    url: ADDY_URL,
    init: {
      method: 'POST' as const,
      redirect: 'error' as const,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ domain: ADDY_DOMAIN, description: note }),
    },
  };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Pull the alias address out of a provider response body. */
export function parseAliasResponse(provider: AliasProvider, body: unknown): string {
  const b = body as { alias?: unknown; data?: { email?: unknown } } | null;
  const v = provider === 'simplelogin' ? b?.alias : b?.data?.email;
  if (typeof v !== 'string' || v.length > 254 || !EMAIL.test(v)) throw new AliasError('bad-response');
  return v;
}

export async function generateAlias(
  provider: AliasProvider,
  apiKey: string,
  hostname: string | undefined,
  fetchFn: FetchFn = globalThis.fetch as unknown as FetchFn,
): Promise<string> {
  const { url, init } = buildAliasRequest(provider, apiKey, hostname);
  let res: Awaited<ReturnType<FetchFn>>;
  try {
    res = await fetchFn(url, init);
  } catch {
    throw new AliasError('network');
  }
  if (res.status === 401 || res.status === 403) throw new AliasError('unauthorized');
  if (res.status === 429) throw new AliasError('rate-limited');
  if (!res.ok) throw new AliasError('server-error');
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new AliasError('bad-response');
  }
  return parseAliasResponse(provider, body);
}

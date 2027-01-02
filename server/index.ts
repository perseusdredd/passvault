/**
 * PassVault sync server. Zero dependencies (node built-ins only).
 * Stores ONLY opaque ciphertext (the client's AccountBlob as a string). It never sees
 * keys or plaintext, and never logs request bodies or tokens.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { BlobStore, ShareStore } from './store';
import { SHARE_VIEWER_HTML } from './share-viewer';
import { dirname, join } from 'node:path';
import { scheduleBackups } from './backup';
import { serveWeb } from './static';
import { createHibpProxy, type UpstreamFetch } from './hibp';
import { AuthStore, type LoginRecord, consoleMailer, normalizeEmail, resendMailer, validAuthKey, validKdf, type Mailer } from './auth';

const MAX_BODY = 16 * 1024 * 1024;
const MAX_SHARE_BODY = 64 * 1024;
const MAX_ENVELOPE = 1024 * 1024;
const MAX_INBOX = 100;
/** total size of one account's undelivered shares (clients read at most this much) */
const MAX_INBOX_CHARS = 8 * 1024 * 1024;
const MAX_LISTENERS = 20;
const MAX_PUBKEY = 8 * 1024;
const DEFAULT_SHARE_TTL_SEC = 24 * 3600;
const MAX_SHARE_TTL_SEC = 7 * 24 * 3600;

export interface StartedServer {
  server: Server;
  port: number;
  close(): Promise<void>;
}

export interface RateLimits {
  /** new accounts per IP per hour */
  accountsPerHour: number;
  /** POST /v1/shares per IP per minute */
  sharesPerMin: number;
  /** POST inbox deliveries per IP per minute */
  inboxPerMin: number;
  /** POST inbox deliveries per target account per minute */
  inboxPerTargetPerMin: number;
  /** verification-code mails per IP per hour */
  codesPerHour: number;
  /** prelogin/login attempts per IP per minute */
  loginsPerMin: number;
  /** breach-check proxy lookups per IP per minute */
  hibpPerMin: number;
}

const envInt = (name: string, dflt: number): number => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : dflt;
};

function defaultLimits(): RateLimits {
  return {
    accountsPerHour: envInt('RL_ACCOUNTS_PER_HOUR', 20),
    sharesPerMin: envInt('RL_SHARES_PER_MIN', 60),
    inboxPerMin: envInt('RL_INBOX_PER_MIN', 60),
    inboxPerTargetPerMin: envInt('RL_INBOX_PER_TARGET_PER_MIN', 120),
    codesPerHour: envInt('RL_CODES_PER_HOUR', 10),
    loginsPerMin: envInt('RL_LOGINS_PER_MIN', 20),
    hibpPerMin: envInt('RL_HIBP_PER_MIN', 300),
  };
}

/** Fixed-window in-memory counter. Expired keys are swept when the map grows large. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  /** true when the request is allowed (and counted). */
  allow(key: string, limit: number, windowMs: number): boolean {
    const t = this.now();
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
    const cur = this.hits.get(key);
    if (!cur || cur.resetAt <= t) {
      this.hits.set(key, { count: 1, resetAt: t + windowMs });
      return true;
    }
    if (cur.count >= limit) return false;
    cur.count++;
    return true;
  }
}

export interface ServerOptions {
  /** per-IP / per-target rate limits (defaults from RL_* env vars) */
  rateLimits?: Partial<RateLimits>;
  /** allowed CORS origin (default: CORS_ORIGIN env, else '*'). Set a specific origin in production. */
  corsOrigin?: string;
  /** trust X-Forwarded-For for the client IP (only behind a trusted reverse proxy; env TRUST_PROXY=1) */
  trustProxy?: boolean;
  /** optional JSON file for persistence */
  dataFile?: string;
  /** optional JSON file for share persistence (default: in-memory only) */
  sharesFile?: string;
  /** optional JSON file for email accounts */
  usersFile?: string;
  /** HMAC secret for fake KDF salts of unknown emails (env SERVER_SECRET; random per start if unset) */
  serverSecret?: string;
  /** sends signup codes (default: console, dev only) */
  mailer?: Mailer;
  /** allow anonymous POST /v1/accounts (env ANON_ACCOUNTS=0 disables) */
  anonymousAccounts?: boolean;
  /** folder with the web app build, served under /app/ (env WEB_DIR) */
  webDir?: string;
  /** upstream fetch for the breach-check proxy (tests) */
  hibpFetch?: UpstreamFetch;
  /** send Strict-Transport-Security (only behind a TLS proxy; env HSTS=1) */
  hsts?: boolean;
}

const sha256hex = (s: string) => createHash('sha256').update(s).digest('hex');
/** Content is part of it: a restored backup can reach the same version number with another vault. */
const blobTag = (version: number, blob: string) => `${version}-${sha256hex(blob).slice(0, 32)}`;

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

let corsOrigin = process.env.CORS_ORIGIN || '*';

function cors(res: ServerResponse): void {
  // '*' is for dev only: production must set CORS_ORIGIN to the extension/web origin
  res.setHeader('Access-Control-Allow-Origin', corsOrigin);
  if (corsOrigin !== '*') res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, If-Match, If-None-Match');
  res.setHeader('Access-Control-Max-Age', '600');
}

function send(res: ServerResponse, status: number, body?: unknown): void {
  cors(res);
  if (body === undefined) {
    res.writeHead(status);
    res.end();
    return;
  }
  const json = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) });
  res.end(json);
}

/** A too large body is read to its end and dropped, so the client gets the 413 and not a broken connection; far beyond that it is cut off. */
function readBody(req: IncomingMessage, max = MAX_BODY): Promise<string> {
  return new Promise((resolve, reject) => {
    let chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= max) chunks.push(c);
      else chunks = [];
      if (size > max + 4 * MAX_BODY) req.destroy(new Error('too large'));
    });
    req.on('end', () => (size > max ? reject(new Error('too large')) : resolve(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });
}

async function readJson<T>(req: IncomingMessage, res: ServerResponse, max: number): Promise<T | null> {
  let body: string;
  try {
    body = await readBody(req, max);
  } catch {
    send(res, 413, { error: 'too large' });
    return null;
  }
  try {
    const v = JSON.parse(body) as unknown;
    if (v && typeof v === 'object') return v as T;
  } catch {
    // fall through to 400
  }
  send(res, 400, { error: 'bad json' });
  return null;
}

export async function startServer(port = 0, opts: ServerOptions = {}): Promise<StartedServer> {
  corsOrigin = opts.corsOrigin ?? (process.env.CORS_ORIGIN || '*');
  const limits: RateLimits = { ...defaultLimits(), ...opts.rateLimits };
  const limiter = new RateLimiter();
  const trustProxy = opts.trustProxy ?? process.env.TRUST_PROXY === '1';
  const clientIp = (req: IncomingMessage): string => {
    if (trustProxy) {
      const xff = req.headers['x-forwarded-for'];
      // the last entry is the one our proxy wrote; the ones before it can be sent by the client to get past the limits
      const last = (Array.isArray(xff) ? xff.join(',') : xff)?.split(',').pop()?.trim();
      if (last) return last;
    }
    return req.socket.remoteAddress ?? 'unknown';
  };
  const store = new BlobStore(opts.dataFile);
  const shares = new ShareStore(opts.sharesFile);
  const hibp = createHibpProxy(opts.hibpFetch);
  const listeners = new Map<string, Set<ServerResponse>>();

  const bearerHash = (req: IncomingMessage): string | null => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    return m ? sha256hex(m[1] ?? '') : null;
  };
  const authorized = (req: IncomingMessage, id: string): boolean => {
    const presented = bearerHash(req);
    // compare against a dummy even when the account is unknown, to keep timing uniform
    const hashes = store.tokenHashes(id);
    let ok = false;
    for (const h of hashes.length ? hashes : [sha256hex('no-such-account')]) if (presented && safeEqualHex(presented, h)) ok = true;
    return ok && hashes.length > 0;
  };

  const auth = new AuthStore(opts.serverSecret ?? process.env.SERVER_SECRET ?? randomBytes(32).toString('hex'), opts.usersFile);
  const dropLogin = (id: string): void => {
    try { store.forgetLogin(id); } catch { /* still right, and applied again at the next start */ }
  };
  for (const [id, login] of store.logins()) if (auth.follow(id, login as LoginRecord)) dropLogin(id);
  const mailer: Mailer = opts.mailer ?? consoleMailer;
  const anonymousAccounts = opts.anonymousAccounts ?? process.env.ANON_ACCOUNTS !== '0';
  const newSession = (accountId: string): string => {
    const token = randomBytes(32).toString('base64url');
    store.addSession(accountId, sha256hex(token));
    return token;
  };

  async function handleAuth(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const ip = clientIp(req);
    if (path === '/v1/auth/logout') {
      const h = bearerHash(req);
      const parsed = await readJson<{ accountId?: unknown }>(req, res, 1024);
      if (!parsed) return;
      const id = typeof parsed.accountId === 'string' ? parsed.accountId : '';
      if (!h || !authorized(req, id)) return send(res, 401, { error: 'unauthorized' });
      store.removeSession(id, h);
      return send(res, 200, { ok: true });
    }
    if (path === '/v1/auth/logout-others') {
      // lost device: keep only the caller's session (same as after a password change, without changing it)
      const h = bearerHash(req);
      const parsed = await readJson<{ accountId?: unknown }>(req, res, 1024);
      if (!parsed) return;
      const id = typeof parsed.accountId === 'string' ? parsed.accountId : '';
      if (!h || !authorized(req, id)) return send(res, 401, { error: 'unauthorized' });
      const before = store.tokenHashes(id).length;
      store.clearSessions(id, h);
      return send(res, 200, { ok: true, removed: before - store.tokenHashes(id).length });
    }
    const body = await readJson<Record<string, unknown>>(req, res, 8 * 1024);
    if (!body) return;
    const email = normalizeEmail(body.email);
    if (!email) return send(res, 400, { error: 'invalid email' });

    if (path === '/v1/auth/code') {
      // signup step 1: mail a 6-digit code. Same reply whether or not the email exists.
      if (!limiter.allow(`code-ip:${ip}`, limits.codesPerHour, 3600_000) || !limiter.allow(`code-to:${email}`, 5, 3600_000)) {
        return send(res, 429, { error: 'rate limited' });
      }
      // not awaited: the answer must take the same time whether or not the email is registered
      if (!auth.has(email)) mailer.sendCode(email, auth.issueCode(email)).catch((e: unknown) => console.error('signup mail failed:', e instanceof Error ? e.message : 'unknown'));
      return send(res, 200, { ok: true });
    }
    if (path === '/v1/auth/register') {
      if (!limiter.allow(`reg-ip:${ip}`, limits.accountsPerHour, 3600_000)) return send(res, 429, { error: 'rate limited' });
      const kdf = validKdf(body.kdf);
      if (!kdf || !validAuthKey(body.authKey)) return send(res, 400, { error: 'invalid request' });
      if (!auth.checkCode(email, body.code)) return send(res, 400, { error: 'invalid code' });
      if (auth.has(email)) return send(res, 409, { error: 'email taken' });
      const accountId = randomUUID();
      store.createAccount(accountId, '');
      auth.create(email, accountId, body.authKey, kdf);
      return send(res, 201, { accountId, token: newSession(accountId) });
    }
    if (path === '/v1/auth/prelogin') {
      if (!limiter.allow(`pre-ip:${ip}`, limits.loginsPerMin, 60_000)) return send(res, 429, { error: 'rate limited' });
      return send(res, 200, { kdf: auth.kdfFor(email) });
    }
    if (path === '/v1/auth/login') {
      if (!limiter.allow(`login-ip:${ip}`, limits.loginsPerMin, 60_000) || !limiter.allow(`login-to:${email}`, 10, 15 * 60_000)) {
        return send(res, 429, { error: 'rate limited' });
      }
      const accountId = validAuthKey(body.authKey) ? auth.verify(email, body.authKey) : null;
      if (!accountId) return send(res, 401, { error: 'wrong email or password' });
      return send(res, 200, { accountId, token: newSession(accountId) });
    }
    if (path === '/v1/auth/rekey') {
      // password change: caller proves the session, sends the new kdf + auth key; other devices are signed out
      const id = typeof body.accountId === 'string' ? body.accountId : '';
      const h = bearerHash(req);
      if (!h || !authorized(req, id) || auth.emailOf(id) !== email) return send(res, 401, { error: 'unauthorized' });
      const kdf = validKdf(body.kdf);
      if (!kdf || !validAuthKey(body.authKey)) return send(res, 400, { error: 'invalid request' });
      store.forgetLogin(id); // a leftover one would win over this change
      auth.rekey(id, body.authKey, kdf);
      store.clearSessions(id, h);
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'not found' });
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    if (method === 'OPTIONS') return send(res, 204);
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;

    if ((method === 'GET' || method === 'HEAD') && opts.webDir && path === '/') {
      res.writeHead(302, { Location: '/app/' });
      res.end();
      return;
    }
    if ((method === 'GET' || method === 'HEAD') && opts.webDir && (path === '/app' || path.startsWith('/app/'))) {
      if (await serveWeb(res, path, opts.webDir)) return;
      return send(res, 404, { error: 'not found' });
    }

    if (method === 'POST' && path.startsWith('/v1/auth/')) return handleAuth(req, res, path);

    const hm = /^\/v1\/hibp\/range\/([^/]*)$/.exec(path);
    if (hm) {
      if (method !== 'GET') return send(res, 405, { error: 'method not allowed' });
      if (!limiter.allow(`hibp:${clientIp(req)}`, limits.hibpPerMin, 60_000)) return send(res, 429, { error: 'rate limited' });
      let body: string | null;
      try {
        body = await hibp(hm[1] ?? '');
      } catch {
        return send(res, 502, { error: 'upstream unavailable' });
      }
      if (body === null) return send(res, 400, { error: 'invalid prefix' });
      cors(res);
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }

    if (method === 'POST' && path === '/v1/accounts') {
      if (!anonymousAccounts) return send(res, 403, { error: 'sign up with email' });
      if (!limiter.allow(`acct:${clientIp(req)}`, limits.accountsPerHour, 3600_000)) {
        return send(res, 429, { error: 'rate limited' });
      }
      const accountId = randomUUID();
      const token = randomBytes(32).toString('base64url');
      store.createAccount(accountId, sha256hex(token));
      return send(res, 201, { accountId, token });
    }

    if (method === 'POST' && path === '/v1/shares') {
      if (!limiter.allow(`share:${clientIp(req)}`, limits.sharesPerMin, 60_000)) {
        return send(res, 429, { error: 'rate limited' });
      }
      let body: string;
      try {
        body = await readBody(req, MAX_SHARE_BODY);
      } catch {
        return send(res, 413, { error: 'too large' });
      }
      let parsed: { envelope?: unknown; expiresInSec?: unknown };
      try {
        parsed = JSON.parse(body) as typeof parsed;
      } catch {
        return send(res, 400, { error: 'bad json' });
      }
      if (typeof parsed.envelope !== 'string' || parsed.envelope.length === 0) {
        return send(res, 400, { error: 'envelope required' });
      }
      const req_ttl = parsed.expiresInSec;
      const ttl =
        typeof req_ttl === 'number' && Number.isFinite(req_ttl) && req_ttl > 0
          ? Math.min(Math.floor(req_ttl), MAX_SHARE_TTL_SEC)
          : DEFAULT_SHARE_TTL_SEC;
      const token = randomBytes(24).toString('base64url');
      if (!shares.put(token, parsed.envelope, ttl * 1000)) return send(res, 503, { error: 'full' });
      return send(res, 201, { token });
    }

    const sm = /^\/v1\/shares\/([A-Za-z0-9_-]+)$/.exec(path);
    if (sm) {
      if (method !== 'GET') return send(res, 405, { error: 'method not allowed' });
      // take() checks expiry before burning and is synchronous: concurrent GETs yield one success
      const envelope = shares.take(sm[1] ?? '');
      if (envelope === null) return send(res, 404, { error: 'gone' });
      res.setHeader('Cache-Control', 'no-store');
      return send(res, 200, { envelope });
    }

    if (method === 'GET' && /^\/share\/[A-Za-z0-9_-]+\/?$/.test(path)) {
      cors(res);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'",
      });
      res.end(SHARE_VIEWER_HTML);
      return;
    }

    const pk = /^\/v1\/accounts\/([^/]+)\/pubkey$/.exec(path);
    if (pk) {
      const pid = decodeURIComponent(pk[1] ?? '');
      if (method === 'GET') {
        const publicKey = store.getPublicKey(pid);
        if (publicKey === null) return send(res, 404, { error: 'not found' });
        return send(res, 200, { publicKey });
      }
      if (method === 'POST') {
        if (!authorized(req, pid)) return send(res, 401, { error: 'unauthorized' });
        const parsed = await readJson<{ publicKey?: unknown }>(req, res, MAX_PUBKEY + 1024);
        if (!parsed) return;
        if (typeof parsed.publicKey !== 'string' || parsed.publicKey.length === 0 || parsed.publicKey.length > MAX_PUBKEY) {
          return send(res, 400, { error: 'publicKey required' });
        }
        store.setPublicKey(pid, parsed.publicKey);
        return send(res, 200, { ok: true });
      }
      return send(res, 405, { error: 'method not allowed' });
    }

    const ib = /^\/v1\/accounts\/([^/]+)\/inbox(?:\/([^/]+))?$/.exec(path);
    if (ib) {
      const iid = decodeURIComponent(ib[1] ?? '');
      const shareId = ib[2] ? decodeURIComponent(ib[2]) : undefined;
      if (method === 'POST' && shareId === undefined) {
        // open encrypted delivery: no auth, content is opaque ciphertext
        if (
          !limiter.allow(`inbox-ip:${clientIp(req)}`, limits.inboxPerMin, 60_000) ||
          !limiter.allow(`inbox-to:${iid}`, limits.inboxPerTargetPerMin, 60_000)
        ) {
          return send(res, 429, { error: 'rate limited' });
        }
        const parsed = await readJson<{ from?: unknown; envelope?: unknown }>(req, res, MAX_ENVELOPE + 4096);
        if (!parsed) return;
        if (typeof parsed.envelope !== 'string' || parsed.envelope.length === 0 || parsed.envelope.length > MAX_ENVELOPE) {
          return send(res, 400, { error: 'envelope required' });
        }
        if (typeof parsed.from !== 'string' || parsed.from.length === 0 || parsed.from.length > 256) {
          return send(res, 400, { error: 'from required' });
        }
        const r = store.addInbox(iid, parsed.from, parsed.envelope, MAX_INBOX, MAX_INBOX_CHARS);
        if (r === null) return send(res, 404, { error: 'not found' });
        if (r === 'full') return send(res, 429, { error: 'inbox full' });
        return send(res, 201, { id: r });
      }
      if (method === 'GET' && shareId === undefined) {
        if (!authorized(req, iid)) return send(res, 401, { error: 'unauthorized' });
        res.setHeader('Cache-Control', 'no-store');
        return send(res, 200, { shares: store.listInbox(iid) });
      }
      if (method === 'DELETE' && shareId !== undefined) {
        if (!authorized(req, iid)) return send(res, 401, { error: 'unauthorized' });
        if (!store.removeInbox(iid, shareId)) return send(res, 404, { error: 'not found' });
        return send(res, 200, { ok: true });
      }
      return send(res, 405, { error: 'method not allowed' });
    }

    const rk = /^\/v1\/accounts\/([^/]+)\/rekey$/.exec(path);
    if (rk) {
      // password change in one step: the vault under its new key and the login that goes with it, or neither
      const rid = decodeURIComponent(rk[1] ?? '');
      const h = bearerHash(req);
      if (method !== 'POST') return send(res, 405, { error: 'method not allowed' });
      if (!h || !authorized(req, rid) || auth.emailOf(rid) === null) return send(res, 401, { error: 'unauthorized' });
      const body = await readJson<{ kdf?: unknown; authKey?: unknown; blob?: unknown; version?: unknown }>(req, res, MAX_BODY);
      if (!body) return;
      const kdf = validKdf(body.kdf);
      if (!kdf || !validAuthKey(body.authKey) || typeof body.blob !== 'string') return send(res, 400, { error: 'invalid request' });
      const current = store.currentVersion(rid);
      if (body.version !== current) return send(res, 409, { version: current });
      // one write decides: the login is stored next to the blob until users.json has it too (if need be at the next start)
      const login = auth.loginRecord(body.authKey, kdf);
      const version = store.put(rid, body.blob, { keepSession: h, login });
      if (auth.follow(rid, login)) dropLogin(rid);
      return send(res, 200, { version });
    }

    const m = /^\/v1\/accounts\/([^/]+)\/(blob|events)$/.exec(path);
    if (!m) return send(res, 404, { error: 'not found' });
    const id = decodeURIComponent(m[1] ?? '');
    const kind = m[2];
    if (!authorized(req, id)) return send(res, 401, { error: 'unauthorized' });

    if (kind === 'blob' && method === 'GET') {
      const rec = store.get(id);
      if (!rec) return send(res, 404, { error: 'empty' });
      // in the body, not a header: a compressing proxy rewrites ETag headers
      const etag = blobTag(rec.version, rec.blobJson);
      if (req.headers['if-none-match'] === etag) return send(res, 304);
      return send(res, 200, { blob: rec.blobJson, version: rec.version, etag });
    }

    if (kind === 'blob' && method === 'PUT') {
      const ifMatch = req.headers['if-match'];
      const expected = Number(Array.isArray(ifMatch) ? ifMatch[0] : ifMatch);
      if (ifMatch === undefined || !Number.isInteger(expected) || expected < 0) {
        return send(res, 428, { error: 'If-Match required' });
      }
      let body: string;
      try {
        body = await readBody(req);
      } catch {
        return send(res, 413, { error: 'too large' });
      }
      let blob: unknown;
      try {
        blob = (JSON.parse(body) as { blob?: unknown }).blob;
      } catch {
        return send(res, 400, { error: 'bad json' });
      }
      if (typeof blob !== 'string') return send(res, 400, { error: 'blob must be an opaque string' });
      const current = store.currentVersion(id);
      if (expected !== current) return send(res, 409, { version: current });
      const version = store.put(id, blob);
      for (const l of listeners.get(id) ?? []) l.write(`event: change\ndata: ${JSON.stringify({ version })}\n\n`);
      return send(res, 200, { version, etag: blobTag(version, blob) });
    }

    if (kind === 'events' && method === 'GET') {
      if ((listeners.get(id)?.size ?? 0) >= MAX_LISTENERS) return send(res, 429, { error: 'too many listeners' });
      cors(res);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`event: ready\ndata: ${JSON.stringify({ version: store.currentVersion(id) })}\n\n`);
      let set = listeners.get(id);
      if (!set) listeners.set(id, (set = new Set()));
      const mine = set;
      mine.add(res);
      // finds out about phones that vanished, and keeps proxies from cutting a quiet stream
      const beat = setInterval(() => res.write(': beat\n\n'), 45_000).unref();
      req.on('close', () => { clearInterval(beat); mine.delete(res); });
      return;
    }

    return send(res, 405, { error: 'method not allowed' });
  }

  const hsts = opts.hsts ?? process.env.HSTS === '1';
  const server = createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (hsts) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    void handle(req, res).catch((e: unknown) => {
      // URIError: a path with a broken %-escape
      if (!res.headersSent) send(res, e instanceof URIError ? 400 : 500, { error: e instanceof URIError ? 'bad request' : 'internal' });
      else res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(port, resolve));
  const actual = (server.address() as AddressInfo).port;
  return {
    server,
    port: actual,
    close: () =>
      new Promise<void>((resolve) => {
        for (const set of listeners.values()) for (const r of set) r.end();
        listeners.clear();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

// CLI entry: `npx tsx server/index.ts` (PORT, DATA_FILE env vars)
const entry = process.argv[1]?.replace(/\\/g, '/') ?? '';
if (/server\/index\.(ts|js)$/.test(entry)) {
  const port = Number(process.env.PORT ?? 8787);
  const { RESEND_API_KEY, MAIL_FROM } = process.env;
  if (process.env.NODE_ENV === 'production' && (!RESEND_API_KEY || !MAIL_FROM || !process.env.SERVER_SECRET)) {
    console.error('production needs RESEND_API_KEY, MAIL_FROM and SERVER_SECRET');
    process.exit(1);
  }
  void startServer(port, {
    dataFile: process.env.DATA_FILE,
    sharesFile: process.env.SHARES_FILE,
    usersFile: process.env.USERS_FILE,
    webDir: process.env.WEB_DIR,
    mailer: RESEND_API_KEY && MAIL_FROM ? resendMailer(RESEND_API_KEY, MAIL_FROM) : consoleMailer,
  }).then((s) => {
    console.log(`passvault sync server listening on :${s.port} (ciphertext only)`);
    const files = [process.env.DATA_FILE, process.env.USERS_FILE, process.env.SHARES_FILE].filter((f): f is string => !!f);
    if (files[0]) scheduleBackups({ files, dir: process.env.BACKUP_DIR || join(dirname(files[0]), 'backups') });
  });
}

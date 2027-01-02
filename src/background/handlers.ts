import { contentKey } from '@core/portability/dedupe';
import { announce, LOCKED_CHANNEL, type FrameContext, type RpcHandlers, type SenderContext } from '@/lib/rpc';
import type { VaultStore } from '@core/vault/types';
import { profileValues, PROFILE_TYPES } from '@core/vault/profile';
import { uriMatchesOrigin, b64DecodedLength, baseDomain, itemOtp, siteNeverFill } from '@core/vault/store';
import type { Settings } from '@core/models/settings';
import { totpNow } from '@core/rs';
import { isHotp, parseOtpauth } from '@core/totp';
import { foldSearch, parseTags } from '@core/models/tag';
import { generate } from '@core/generator';
import type { VaultItem, PasskeyRecord } from '@core/models/item';
import { createCredential, getAssertion, resolveRpId, isDeclined, PasskeyError } from '@/content/passkey/webauthn';
import type { CreationOptionsJSON, RequestOptionsJSON } from '@/content/passkey/messages';
import { toB64url, fromB64url } from '@/content/passkey/b64url';
import type { ConsentRequest, ConsentResult } from '@/lib/consent';
import { loadSettings, mergeSettings, saveSettings } from './settingsStore';
import { createSyncService, type SyncService, type SyncClientLike } from './sync';
import { cancelConsent, requestConsent } from './consent';
import { createThrottle, type Throttle } from './throttle';
import { createClipboardClearer, type ClipboardClearer } from './lifecycle';
import { clearClipboardViaOffscreen } from './clipboard';
import type { Kv } from './kv';
import { encryptShare, buildShareablePayload } from '@core/share';
import { SYNC_CREDS_KEY } from './sync';
import { loginField } from '@core/models/login';
import { MAX_PUSH_CHARS, pushBody } from '@core/sync/client';
import { createAccount } from './account';
import { cryptoEngine } from '@core/crypto/engine';
import { runAudit, runAuditWithBreaches, checkPwned, findDuplicates, mergeItems } from '@core/watchtower';
import { generateAlias, AliasError, type FetchFn as AliasFetchFn } from '@core/alias';
import { buildSharePayload, parseSharePayload, payloadToItem } from '@core/share/account';

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_ITEM_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_NAME_LEN = 255;
const MAX_MIME_LEN = 255;
/** L5: client-side inbox aggregate caps */
const MAX_INBOX_RECORDS = 200;
const MAX_INBOX_BYTES = 8 * 1024 * 1024;
/** device-bound quick-unlock record (chrome.storage.local, never synced, never logged) */
const QUICK_KEY = 'pv:quick';
/** "account id, public key" last put on the server for account sharing */
const KEY_PUBLISHED = 'pv:key-published';
const B64_RE =/^[A-Za-z0-9+/]*={0,2}$/;
type ShareData = NonNullable<ReturnType<typeof parseSharePayload>>['data'];

export interface HandlerDeps {
  store: VaultStore;
  /** settings persistence; defaults to chrome.storage.local backed */
  settings?: {
    load(): Promise<Settings>;
    save(s: Settings): Promise<void>;
  };
  /** called after settings change (lifecycle reschedules alarms) */
  onSettingsChanged?: (s: Settings) => void;
  /** called after lock/unlock/create so lifecycle can manage alarms */
  onStateChanged?: () => void;
  /** the user did something in PassVault: the auto-lock countdown starts over */
  onActivity?: () => void;
  /** desktop only: after a successful password unlock (daily encrypted backup is keyed to it) */
  onUnlocked?: (masterPassword: string) => void;
  /** sync service (index.ts shares it with the alarm); built from the deps below when omitted */
  sync?: SyncService;
  syncKv?: Kv;
  createSyncClient?: () => SyncClientLike;
  registerAccount?: (serverUrl: string) => Promise<{ accountId: string; token: string }>;
  /** unlock throttle (M5); defaults to chrome.storage.session backed */
  throttle?: Throttle;
  /** clipboard clear scheduler (M7) */
  clipboard?: ClipboardClearer;
  /** passkey consent prompt (H2) */
  requestConsent?: (req: ConsentRequest) => Promise<ConsentResult>;
  /** injectable network (tests); defaults to global fetch */
  fetchFn?: typeof fetch;
  /** breach-check range endpoint (web app: the server's same-origin proxy, CSP allows only 'self') */
  hibpRangeUrl?: string;
}

/** drop undefined optional fields so the request is plain serializable data */
function stripUndefined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

export function createHandlers(deps: HandlerDeps): RpcHandlers {
  const { store } = deps;
  const settingsIo = deps.settings ?? { load: loadSettings, save: saveSettings };
  const throttle = deps.throttle ?? createThrottle();
  const clipboard = deps.clipboard ?? createClipboardClearer(clearClipboardViaOffscreen);
  const askConsent = deps.requestConsent ?? requestConsent;
  const sync =
    deps.sync ??
    createSyncService({
      store,
      getSettings: () => settingsIo.load(),
      patchSync: async (patch) => {
        const next = mergeSettings(await settingsIo.load(), { sync: patch } as Partial<Settings>);
        await settingsIo.save(next);
        deps.onSettingsChanged?.(next);
      },
      ...(deps.syncKv ? { kv: deps.syncKv } : {}),
      ...(deps.createSyncClient ? { createClient: deps.createSyncClient } : {}),
      ...(deps.registerAccount ? { registerAccount: deps.registerAccount } : {}),
    });

  /** The alias API key and whose it is ("provider\nkey"; older ones are only the key and become the current provider's). */
  const aliasKey = async () => {
    const [raw, { aliasProvider: provider }] = [await store.getAliasApiKey(), await settingsIo.load()];
    if (!raw) return { saved: null, provider };
    const cut = raw.indexOf('\n');
    if (cut >= 0) return { saved: { provider: raw.slice(0, cut), key: raw.slice(cut + 1) }, provider };
    if (provider !== 'none') await store.setAliasApiKey(`${provider}\n${raw}`);
    return { saved: { provider: provider === 'none' ? null : provider, key: raw }, provider };
  };

  const doFetch: typeof fetch = (...a) => (deps.fetchFn ?? fetch)(...a);
  const te = new TextEncoder();
  const td = new TextDecoder();
  /** pending account shares decrypted from the inbox, keyed by share id (worker memory only) */
  const pendingShares = new Map<string, { from: string; shareId: string; payload: ShareData }>();
  /** H-A3: shareIds seen this worker lifetime (non-secret). pending: shareId -> inbox record id; accepted: done. */
  const pendingShareIds = new Map<string, string>();
  const acceptedShareIds = new Set<string>();
  /** M1: drop every decrypted share held in memory */
  const clearPending = () => {
    pendingShares.clear();
    pendingShareIds.clear();
  };

  interface SyncC {
    base: string;
    accountId: string;
    token: string;
  }
  const syncCreds = async (): Promise<SyncC | null> => {
    const got = (await chrome.storage.local.get(SYNC_CREDS_KEY)) as Record<
      string,
      { serverUrl?: unknown; accountId?: unknown; token?: unknown } | undefined
    >;
    const c = got[SYNC_CREDS_KEY];
    if (!c || typeof c.serverUrl !== 'string' || !c.serverUrl) return null;
    if (typeof c.accountId !== 'string' || !c.accountId || typeof c.token !== 'string' || !c.token) return null;
    return { base: c.serverUrl.replace(/\/+$/, ''), accountId: c.accountId, token: c.token };
  };
  const account = createAccount({
    store,
    sync,
    fetchFn: doFetch,
    unlock: (masterPassword) => handlers['vault.unlock']({ masterPassword }, {} as never),
    token: async () => (await syncCreds())?.token ?? null,
  });
  const readQuick = async (): Promise<{
    credentialId: string;
    prfSalt: string;
    sealed: { iv: string; ct: string };
  } | null> => {
    const got = (await chrome.storage.local.get(QUICK_KEY)) as Record<string, unknown>;
    const q = got[QUICK_KEY] as
      | { credentialId?: unknown; prfSalt?: unknown; sealed?: { iv?: unknown; ct?: unknown } }
      | undefined;
    if (!q || typeof q.credentialId !== 'string' || typeof q.prfSalt !== 'string') return null;
    if (!q.sealed || typeof q.sealed.iv !== 'string' || typeof q.sealed.ct !== 'string') return null;
    return { credentialId: q.credentialId, prfSalt: q.prfSalt, sealed: { iv: q.sealed.iv, ct: q.sealed.ct } };
  };
  const isLocked = (e: unknown) => e instanceof Error && e.message === 'vault is locked';
  const auth = (c: SyncC) => ({ Authorization: `Bearer ${c.token}` });

  // M5: serialize unlock attempts so parallel guesses cannot bypass the counter.
  let unlockChain: Promise<unknown> = Promise.resolve();
  const serialized = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = unlockChain.then(fn, fn);
    unlockChain = run.catch(() => {});
    return run;
  };

  /** credential ids already held for this rpId (excludeCredentials check) */
  const existingPasskeyIds = async (rpId: string): Promise<string[]> => {
    const ids: string[] = [];
    for (const m of await store.listItems({})) {
      if (m.type !== 'passkey') continue;
      const pk = (await store.getItem(m.id))?.passkey;
      if (pk && pk.rpId === rpId) ids.push(pk.credentialId);
    }
    return ids;
  };

  /**
   * H1: content senders may only touch items whose saved URIs match the
   * sender-derived origin. Extension pages are exempt.
   */
  /** Content sender on a site the user put on the never-fill list: PassVault stays out entirely. */
  const neverFillFor = async (ctx: SenderContext): Promise<boolean> =>
    ctx.kind === 'content' && siteNeverFill(ctx.origin, (await settingsIo.load()).neverFillSites);

  const requireItemForSender = async (id: string, ctx: SenderContext): Promise<void> => {
    if (ctx.kind !== 'content') return;
    const item = await store.getItem(id);
    if (!item || !item.uris.some((u) => uriMatchesOrigin(u, ctx.url ?? ctx.origin)) || (await neverFillFor(ctx))) {
      throw new Error('not authorized');
    }
  };

  // ---- save/update prompt state (per tab, in memory only, never persisted) ----
  type PendingCred = { origin: string; url: string; username: string; password: string; at: number };
  const PENDING_TTL_MS = 2 * 60_000;
  const pendingCreds = new Map<number, PendingCred>();
  /** user name typed on the step before the password page, per tab */
  const typedUsers = new Map<number, { origin: string; username: string; at: number }>();
  const pendingFor = (ctx: SenderContext): PendingCred | null => {
    if (ctx.kind !== 'content' || ctx.tabId === undefined) return null;
    const p = pendingCreds.get(ctx.tabId);
    if (p && Date.now() - p.at > PENDING_TTL_MS) { pendingCreds.delete(ctx.tabId); return null; }
    return p ?? null;
  };
  const sameSite = (a: string, b: string): boolean => {
    try { return baseDomain(new URL(a).hostname) === baseDomain(new URL(b).hostname); } catch { return false; }
  };
  /** Decide new / update / none by comparing against logins already saved for the staged origin. */
  const resolveCred = async (p: PendingCred): Promise<{ action: 'new' | 'update' | 'none'; item?: VaultItem }> => {
    const want = p.username.trim().toLowerCase();
    const logins: VaultItem[] = [];
    for (const m of await store.itemsForOrigin(p.url)) {
      const it = m.type === 'login' ? await store.getItem(m.id) : null;
      if (it) logins.push(it);
    }
    const has = (it: VaultItem) => loginField(it, 'password')?.value === p.password;
    // no user name on the page (password-only step, change form): a known password needs no question,
    // and with one login on the site there is no doubt whose password it is
    if (!want && logins.some(has)) return { action: 'none' };
    const item = logins.find((it) => (loginField(it, 'username')?.value ?? '').trim().toLowerCase() === want)
      ?? (!want && logins.length === 1 ? logins[0] : undefined);
    if (!item) return { action: 'new' };
    return has(item) ? { action: 'none' } : { action: 'update', item };
  };

  const requireSecureContent = (ctx: SenderContext): void => {
    if (ctx.kind !== 'content') return;
    const u = new URL(ctx.origin);
    if (u.protocol !== 'https:' && u.hostname !== 'localhost') throw new Error('not authorized');
  };

  /** Origin used for passkey/autofill: sender-derived for content, payload for extension pages. */
  const originFor = (ctx: SenderContext, payloadOrigin: string): string =>
    ctx.kind === 'content' ? ctx.origin : payloadOrigin;

  /**
   * 'silent' allows no UI at all; 'conditional' (autofill on page load, automatic upgrade to a passkey) comes
   * without a click, and a window must never pop up by itself: the browser's own handling takes both.
   */
  const withoutClick = (options: unknown): boolean =>
    ['silent', 'conditional'].includes((options as { mediation?: unknown } | null)?.mediation as string);

  /** Embedded in another site? A sub-frame that did not say so counts as embedded. */
  const frameOf = (ctx: SenderContext, frame: unknown): FrameContext => {
    if (ctx.kind !== 'content' || !ctx.frameId) return { crossOrigin: false };
    const f = frame as Partial<FrameContext> | undefined;
    if (f?.crossOrigin === false) return { crossOrigin: false };
    return typeof f?.topOrigin === 'string' ? { crossOrigin: true, topOrigin: f.topOrigin } : { crossOrigin: true };
  };
  /** Passkeys this request can use, newest first. They belong to the rpId, not to the host they were made on. */
  const passkeysFor = async (rpId: string, opts: RequestOptionsJSON): Promise<VaultItem[]> => {
    const allow = new Set((opts.allowCredentials ?? []).map((c) => c.id));
    const found: VaultItem[] = [];
    for (const m of await store.listItems({ type: 'passkey' })) {
      const full = m.archived ? null : await store.getItem(m.id);
      const pk = full?.passkey;
      if (!full || !pk || pk.rpId !== rpId) continue;
      if (allow.size > 0 && !allow.has(pk.credentialId)) continue;
      found.push(full);
    }
    return found.sort((a, b) => b.updatedAt - a.updatedAt);
  };

  /** What the consent window needs to know about the page's request. */
  const askedBy = (ctx: SenderContext, frame: FrameContext, requestId: unknown): Pick<ConsentRequest, 'embeddedIn' | 'requestId'> => ({
    ...(frame.crossOrigin ? { embeddedIn: frame.topOrigin ?? '' } : {}),
    ...(typeof requestId === 'string' ? { requestId: requestKey(ctx, requestId) } : {}),
  });
  const requestKey = (ctx: SenderContext, requestId: string): string =>
    ctx.kind === 'content' ? `${ctx.tabId}:${ctx.frameId}:${requestId.slice(0, 64)}` : requestId;

  /**
   * M3: UV must reflect a REAL master-password re-check. The consent window sends the typed
   * password; verify it here, never store/log it. Returns false when absent or wrong.
   */
  const verifyConsent = async (consent: ConsentResult): Promise<boolean> => {
    let pw: string | undefined = consent.password;
    delete consent.password;
    try {
      if (typeof pw !== 'string' || pw.length === 0) return false;
      return (await store.verifyPassword(pw)) === true;
    } catch {
      return false;
    } finally {
      pw = undefined;
    }
  };

  /**
   * Locked vault + a passkey request: the consent window asks for the master password, we unlock
   * with it, and that same window counts as the user's approval and verification (one prompt).
   */
  const unlockViaConsent = async (req: Omit<ConsentRequest, 'id' | 'locked'>): Promise<boolean> => {
    const c = await askConsent(stripUndefined<ConsentRequest>({ ...req, id: crypto.randomUUID(), locked: true }));
    const pw = c.password;
    delete c.password;
    if (!c.approved || typeof pw !== 'string' || pw.length === 0) return false;
    return (await handlers['vault.unlock']({ masterPassword: pw }, { kind: 'extension' })).ok;
  };
  const preApproved: ConsentResult = { id: '', approved: true, verified: true };

  /** Apply `next` (null = unchanged) to the tags of every item; returns how many items changed. */
  const retag = async (next: (tags: string[]) => string[] | null): Promise<number> => {
    let changed = 0;
    for (const m of await store.listItems({ includeTrashed: true })) {
      if (!next(m.tags)) continue;
      if (await store.updateItem(m.id, (it) => { const t = next(it.tags); return t && { ...it, tags: t }; })) changed++;
    }
    if (changed) sync.schedule();
    return changed;
  };

  const handlers: RpcHandlers = {
    'vault.state': async () => store.state(),

    'vault.active': async () => {
      deps.onActivity?.();
      return { ok: true };
    },

    'vault.create': async ({ masterPassword }) => {
      const { secretKey } = await store.create(masterPassword);
      deps.onStateChanged?.();
      return { ok: true, secretKey };
    },

    'vault.unlock': ({ masterPassword }) =>
      serialized(async () => {
        const blocked = await throttle.check();
        if (blocked) return { ok: false, error: blocked };
        const ok = await store.unlock(masterPassword);
        if (ok) {
          clearPending();
          const failed = await throttle.failures();
          await throttle.reset();
          deps.onStateChanged?.();
          deps.onUnlocked?.(masterPassword);
          sync.schedule();
          return failed > 0 ? { ok: true, failed } : { ok: true };
        }
        await throttle.recordFailure();
        return { ok: false, error: 'Incorrect master password' };
      }),

    'vault.lock': async () => {
      store.lock();
      clipboard.flushPending(); // a copied secret waiting for its timed clear goes now
      clearPending();
      void sync.flush();
      announce(LOCKED_CHANNEL);
      deps.onStateChanged?.();
      return { ok: true };
    },

    'items.list': async ({ query, vaultId, tag }) => {
      const filter: { query?: string; vaultId?: string; tag?: string } = {};
      if (query !== undefined) filter.query = query;
      if (vaultId !== undefined) filter.vaultId = vaultId;
      if (tag !== undefined) filter.tag = tag;
      return { items: await store.listItems(filter) };
    },

    'items.get': async ({ id }) => ({ item: await store.getItem(id) }),

    'items.save': async ({ item }) => {
      // M8: never accept caller-supplied history (store keeps its own snapshots).
      // Attachments are managed only via attach.*; the store keeps the stored ones.
      const { history: _history, attachments: _att, ...clean } = item;
      const { id } = await store.saveItem(clean);
      sync.schedule();
      return { ok: true, id };
    },

    // only the flag travels: a whole item from the screen could be older than what a sync just merged
    'items.flag': async ({ id, favorite, archived }) => {
      const flags = { ...(typeof favorite === 'boolean' ? { favorite } : {}), ...(typeof archived === 'boolean' ? { archived } : {}) };
      const ok = await store.updateItem(id, (it) => ({ ...it, ...flags }));
      if (ok) sync.schedule();
      return { ok };
    },

    'vault.changePassword': ({ oldPassword, newPassword }) =>
      serialized(async () => {
        // M4: same throttle as unlock; otherwise this is a free password oracle.
        const blocked = await throttle.check();
        if (blocked) return { ok: false, error: blocked };
        try {
          // The server login is derived from the password, and the server copy is replaced: merge other devices'
          // changes in first, then change both places together. One more try when a device synced in between.
          const signedIn = await account.signedIn();
          const change = async (): Promise<boolean | 'sync-first' | 'rekey-unknown' | 'server-old' | 'changed-on-server'> => {
            if (!signedIn) return store.changeMasterPassword(oldPassword, newPassword);
            if (!(await sync.now()).ok) return 'sync-first';
            let step: 'local' | 'server' | 'saving' = 'local';
            return store.changeMasterPassword(oldPassword, newPassword, async (next, authKey) => {
              step = 'server';
              await account.rekey(next, authKey, sync.version());
              step = 'saving';
            }).catch((e: Error) => {
              if (step === 'saving') return 'changed-on-server';
              if (step === 'local') throw e;
              return e.message === 'rekey-unknown' || e.message === 'server-old' ? e.message : 'sync-first';
            });
          };
          let ok = await change();
          if (ok === 'sync-first') ok = await change();
          if (typeof ok === 'string') return { ok: false, error: ok };
          if (!ok) {
            await throttle.recordFailure();
            return { ok: false, error: 'wrong-password' };
          }
          await throttle.reset();
          // Biometric quick-unlock seals the OLD master password; invalidate it after a change
          // so a stale sealed password can never unlock the vault.
          try { await chrome.storage.local.remove('pv:quick'); } catch { /* best effort */ }
          // signed out of sync here: the account keeps the old password until this device signs in again
          if (!signedIn && (await account.linked())) return { ok: true, error: 'account-rekey-failed' };
          return { ok: true };
        } catch (e) {
          if (e instanceof Error && e.message === 'vault is locked') return { ok: false, error: 'locked' };
          throw e;
        }
      }),

    'attach.add': async ({ itemId, name, mime, dataB64 }) => {
      // L4: validate before any size math
      if (typeof name !== 'string' || typeof mime !== 'string' || typeof dataB64 !== 'string') {
        return { ok: false, error: 'invalid' };
      }
      if (name.length > MAX_NAME_LEN || mime.length > MAX_MIME_LEN) return { ok: false, error: 'invalid' };
      if (dataB64.length > Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 4) return { ok: false, error: 'too-large' };
      if (dataB64.length % 4 !== 0 || !B64_RE.test(dataB64)) return { ok: false, error: 'invalid' };
      const size = b64DecodedLength(dataB64);
      if (size > MAX_ATTACHMENT_BYTES) return { ok: false, error: 'too-large' };
      try {
        const existing = await store.listAttachments(itemId);
        const total = existing.reduce((n, a) => n + a.size, 0) + size;
        if (total > MAX_ITEM_ATTACHMENT_BYTES) return { ok: false, error: 'too-large' };
        // a vault over the server's limit would stop syncing altogether (the file is sealed: base64 again)
        if ((await syncCreds()) && pushBody((await store.exportBlob())!).length + (dataB64.length * 4) / 3 > MAX_PUSH_CHARS) {
          return { ok: false, error: 'sync-full' };
        }
        const attachmentId = await store.addAttachment(itemId, { name, mime, dataB64 });
        sync.schedule();
        return { ok: true, attachmentId };
      } catch (e) {
        if (e instanceof Error && e.message === 'vault is locked') return { ok: false, error: 'locked' };
        if (e instanceof Error && e.message === 'item not found') return { ok: false, error: 'not-found' };
        throw e;
      }
    },

    'attach.list': async ({ itemId }) => {
      try {
        return { attachments: await store.listAttachments(itemId) };
      } catch (e) {
        if (e instanceof Error && e.message === 'vault is locked') return { attachments: [] };
        throw e;
      }
    },

    'attach.get': async ({ itemId, attachmentId }) => {
      try {
        const a = await store.getAttachment(itemId, attachmentId);
        return a ? { dataB64: a.dataB64, name: a.name, mime: a.mime } : { dataB64: null };
      } catch (e) {
        if (e instanceof Error && e.message === 'vault is locked') return { dataB64: null };
        throw e;
      }
    },

    'attach.remove': async ({ itemId, attachmentId }) => {
      try {
        await store.removeAttachment(itemId, attachmentId);
        sync.schedule();
        return { ok: true };
      } catch (e) {
        if (e instanceof Error && (e.message === 'vault is locked' || e.message === 'item not found')) {
          return { ok: false };
        }
        throw e;
      }
    },

    'items.history': async ({ id }) => ({ versions: await store.listHistory(id) }),

    'items.restore': async ({ id, index }) => {
      await store.restoreVersion(id, index);
      sync.schedule();
      return { ok: true };
    },

    'items.clearHistory': async ({ id }) => {
      if (typeof id !== 'string' || !id) return { ok: false, removed: 0 };
      const removed = await store.clearHistory(id);
      if (removed > 0) sync.schedule();
      return { ok: true, removed };
    },

    'share.create': async ({ itemId, expiresInSec }) => {
      if (store.state().state !== 'unlocked') throw new Error('vault is locked');
      const got = (await chrome.storage.local.get(SYNC_CREDS_KEY)) as Record<string, { serverUrl?: unknown } | undefined>;
      const serverUrl = got[SYNC_CREDS_KEY]?.serverUrl;
      if (typeof serverUrl !== 'string' || !serverUrl) return { ok: false, error: 'no-server' };
      const base = serverUrl.replace(/\/+$/, '');
      const item = await store.getItem(itemId);
      if (!item) return { ok: false, error: 'not-found' };
      const { envelope, keyB64 } = await encryptShare(buildShareablePayload(item));
      let token: unknown;
      try {
        const r = await fetch(`${base}/v1/shares`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ envelope, ...(expiresInSec !== undefined ? { expiresInSec } : {}) }),
        });
        if (!r.ok) return { ok: false, error: 'server-error' };
        token = ((await r.json()) as { token?: unknown }).token;
      } catch {
        return { ok: false, error: 'network' };
      }
      if (typeof token !== 'string') return { ok: false, error: 'server-error' };
      return { ok: true, url: `${base}/share/${token}#${keyB64}` };
    },

    // Emergency Kit: extension popup only (router gating keeps content scripts out). Never logged.
    'account.emergencyKit': async () => {
      if (store.state().state !== 'unlocked') throw new Error('vault is locked');
      const skGot = (await chrome.storage.local.get('pv:sk')) as Record<string, unknown>;
      const syncGot = (await chrome.storage.local.get(SYNC_CREDS_KEY)) as Record<string, unknown>;
      const sk = skGot['pv:sk'];
      const sync = syncGot[SYNC_CREDS_KEY] as { accountId?: unknown } | undefined;
      return {
        secretKey: typeof sk === 'string' && sk ? sk : null,
        accountId: typeof sync?.accountId === 'string' && sync.accountId ? sync.accountId : null,
      };
    },

    'account.ensureKeypair': async ({ ifChanged }) => {
      try {
        if (store.state().state !== 'unlocked') return { ok: false, error: 'locked' };
        const c = await syncCreds();
        if (!c) return { ok: false, error: 'no-server' };
        const known = (await chrome.storage.local.get(KEY_PUBLISHED))[KEY_PUBLISHED];
        if (known !== `${c.accountId} ${await store.getAccountPublicKey()}`) {
          // Another device may have uploaded a key already, and nobody may seal to ours before it is stored there:
          // without a sync before and after making it, this device publishes nothing.
          if (!(await settingsIo.load()).sync.enabled) return { ok: false, error: 'sync-off' };
          if (!(await sync.now()).ok) return { ok: false, error: 'network' };
          await store.ensureAccountKeyPair();
          if (!(await sync.now()).ok) return { ok: false, error: 'network' };
        }
        const { publicKeyB64 } = await store.ensureAccountKeyPair();
        const published = `${c.accountId} ${publicKeyB64}`;
        if (ifChanged && known === published) return { ok: true, publicKey: publicKeyB64 };
        try {
          const r = await doFetch(`${c.base}/v1/accounts/${encodeURIComponent(c.accountId)}/pubkey`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...auth(c) },
            body: JSON.stringify({ publicKey: publicKeyB64 }),
          });
          if (!r.ok) return { ok: false, error: 'server-error' };
        } catch {
          return { ok: false, error: 'network' };
        }
        await chrome.storage.local.set({ [KEY_PUBLISHED]: published });
        sync.schedule();
        return { ok: true, publicKey: publicKeyB64 };
      } catch (e) {
        if (isLocked(e)) return { ok: false, error: 'locked' };
        throw e;
      }
    },

    'share.toAccount': async ({ itemId, toAccountId }) => {
      try {
        if (store.state().state !== 'unlocked') return { ok: false, error: 'locked' };
        const c = await syncCreds();
        if (!c) return { ok: false, error: 'no-server' };
        const item = await store.getItem(itemId);
        if (!item) return { ok: false, error: 'not-found' };
        let recipientPub: string;
        try {
          const r = await doFetch(`${c.base}/v1/accounts/${encodeURIComponent(toAccountId)}/pubkey`);
          if (r.status === 404) return { ok: false, error: 'no-recipient' };
          if (!r.ok) return { ok: false, error: 'server-error' };
          const pk = ((await r.json()) as { publicKey?: unknown }).publicKey;
          if (typeof pk !== 'string' || !pk) return { ok: false, error: 'no-recipient' };
          recipientPub = pk;
        } catch {
          return { ok: false, error: 'network' };
        }
        const bytes = te.encode(
          JSON.stringify(
            buildSharePayload(item, { from: c.accountId, to: toAccountId, shareId: crypto.randomUUID(), ts: Date.now() }),
          ),
        );
        let envelope: string;
        try {
          envelope = await cryptoEngine.hybridSealTo(recipientPub, bytes);
        } catch {
          return { ok: false, error: 'bad-recipient-key' };
        } finally {
          cryptoEngine.zero(bytes);
        }
        try {
          const r = await doFetch(`${c.base}/v1/accounts/${encodeURIComponent(toAccountId)}/inbox`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ from: c.accountId, envelope }),
          });
          if (!r.ok) return { ok: false, error: 'server-error' };
        } catch {
          return { ok: false, error: 'network' };
        }
        return { ok: true };
      } catch (e) {
        if (isLocked(e)) return { ok: false, error: 'locked' };
        throw e;
      }
    },

    'shares.inbox': async () => {
      try {
        if (store.state().state !== 'unlocked') {
          clearPending();
          return { shares: [], unreadable: [] };
        }
        const c = await syncCreds();
        if (!c) return { shares: [], unreadable: [] };
        let records: Array<{ id?: unknown; from?: unknown; envelope?: unknown }>;
        try {
          const r = await doFetch(`${c.base}/v1/accounts/${encodeURIComponent(c.accountId)}/inbox`, {
            headers: auth(c),
          });
          if (!r.ok) throw new Error(`server-${r.status}`);
          const body = (await r.json()) as { shares?: unknown };
          records = Array.isArray(body.shares) ? body.shares : [];
        } catch {
          throw new Error('inbox-failed'); // an empty list would read as "nothing was shared"
        }
        // M1: fetch the private key per operation, drop the reference when done.
        let priv: string | null = await store.getAccountPrivateKeyPkcs8B64();
        if (!priv) return { shares: [], unreadable: [] };
        const out: Array<{ id: string; from: string; title: string }> = [];
        const unreadable: string[] = [];
        try {
          let total = 0;
          for (const rec of records.slice(0, MAX_INBOX_RECORDS)) {
            if (typeof rec.id !== 'string' || typeof rec.from !== 'string' || typeof rec.envelope !== 'string') continue;
            total += rec.envelope.length;
            if (total > MAX_INBOX_BYTES) break;
            try {
              const bytes = await cryptoEngine.hybridOpen(priv, rec.envelope);
              let parsed: ReturnType<typeof parseSharePayload>;
              try {
                parsed = parseSharePayload(JSON.parse(td.decode(bytes)));
              } finally {
                cryptoEngine.zero(bytes);
              }
              if (!parsed) throw new Error('malformed');
              const { meta, data } = parsed;
              // H-A3: sealed meta must be addressed to me; replays of a known shareId are ignored.
              if (meta.to !== c.accountId) throw new Error('not for me');
              if (acceptedShareIds.has(meta.shareId)) continue;
              const owner = pendingShareIds.get(meta.shareId);
              if (owner !== undefined && owner !== rec.id) continue;
              // the vault may have been locked while we were decrypting
              if (store.state().state !== 'unlocked') {
                clearPending();
                return { shares: [], unreadable: [] };
              }
              pendingShares.set(rec.id, { from: meta.from, shareId: meta.shareId, payload: data });
              pendingShareIds.set(meta.shareId, rec.id);
              out.push({ id: rec.id, from: meta.from, title: data.title });
            } catch {
              // undecryptable, malformed or misaddressed: it still takes room in the inbox, so let the user delete it
              unreadable.push(rec.id);
            }
          }
        } finally {
          priv = null;
        }
        return { shares: out, unreadable };
      } catch (e) {
        if (isLocked(e)) {
          clearPending();
          return { shares: [], unreadable: [] };
        }
        throw e;
      }
    },

    'shares.accept': async ({ id }) => {
      try {
        if (store.state().state !== 'unlocked') {
          clearPending();
          return { ok: false, error: 'locked' };
        }
        const c = await syncCreds();
        if (!c) return { ok: false, error: 'no-server' };
        const pending = pendingShares.get(id);
        if (!pending) return { ok: false, error: 'not-found' };
        if (acceptedShareIds.has(pending.shareId)) {
          pendingShares.delete(id);
          return { ok: false, error: 'not-found' };
        }
        const vaults = await store.listVaults();
        const first = vaults[0];
        acceptedShareIds.add(pending.shareId);
        try {
          await store.saveItem(payloadToItem(pending.payload, first ? first.id : ''));
        } catch (e) {
          acceptedShareIds.delete(pending.shareId);
          throw e;
        }
        pendingShares.delete(id);
        pendingShareIds.delete(pending.shareId);
        sync.schedule();
        try {
          await doFetch(`${c.base}/v1/accounts/${encodeURIComponent(c.accountId)}/inbox/${encodeURIComponent(id)}`, {
            method: 'DELETE',
            headers: auth(c),
          });
        } catch {
          // item is saved; a stale inbox record can be dismissed later
        }
        return { ok: true };
      } catch (e) {
        if (isLocked(e)) {
          clearPending();
          return { ok: false, error: 'locked' };
        }
        throw e;
      }
    },

    'shares.dismiss': async ({ id }) => {
      const p = pendingShares.get(id);
      if (p) pendingShareIds.delete(p.shareId);
      pendingShares.delete(id);
      const c = await syncCreds();
      if (!c) return { ok: true };
      try {
        await doFetch(`${c.base}/v1/accounts/${encodeURIComponent(c.accountId)}/inbox/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: auth(c),
        });
      } catch {
        // best effort
      }
      return { ok: true };
    },

    'items.delete': async ({ id, hard }) => {
      await store.deleteItem(id, hard ?? false);
      sync.schedule();
      return { ok: true };
    },

    'items.forOrigin': async ({ origin }, ctx) => {
      const o = originFor(ctx, origin);
      const s = await settingsIo.load();
      if (siteNeverFill(o, s.neverFillSites)) return { items: [] };
      if (ctx.kind !== 'content') return { items: await store.itemsForOrigin(o) };
      return { items: await store.itemsForOrigin(ctx.url ?? o), inlineMenu: s.inlineMenu, submit: s.autofillSubmit };
    },

    'secret.reveal': async ({ id, fieldId }, ctx) => {
      await requireItemForSender(id, ctx);
      deps.onActivity?.(); // also a fill picked on a page
      // pages do not know the fields of an item (imported ones have random ids): they ask by meaning
      if (ctx.kind === 'content') {
        const item = fieldId === 'username' || fieldId === 'password' ? await store.getItem(id) : null;
        return { value: (item && loginField(item, fieldId as 'username' | 'password')?.value) ?? null };
      }
      return { value: await store.revealSecret(id, fieldId) };
    },

    'credentials.stage': async ({ username, password }, ctx) => {
      if (ctx.kind !== 'content' || ctx.tabId === undefined) throw new Error('not authorized');
      if (typeof password !== 'string' || password.length > 1024) throw new Error('invalid');
      if (await neverFillFor(ctx)) throw new Error('not authorized'); // no save prompt, password not held
      let user = typeof username === 'string' ? username.slice(0, 512) : '';
      const at = Date.now();
      if (!password) {
        if (!user) throw new Error('invalid');
        typedUsers.set(ctx.tabId, { origin: ctx.origin, username: user, at });
        return { ok: true };
      }
      const typed = typedUsers.get(ctx.tabId);
      if (!user && typed && at - typed.at < PENDING_TTL_MS && sameSite(typed.origin, ctx.origin)) user = typed.username;
      pendingCreds.set(ctx.tabId, { origin: ctx.origin, url: ctx.url ?? ctx.origin, username: user, password, at });
      return { ok: true };
    },

    'credentials.pending': async (_req, ctx) => {
      const none = { action: 'none' as const, username: '', host: '' };
      const p = pendingFor(ctx);
      // Locked vault: keep the staged credential (it expires on its own) and ask again later.
      if (!p || ctx.kind !== 'content' || !sameSite(p.origin, ctx.origin) || store.state().state !== 'unlocked') return none;
      const { action } = await resolveCred(p);
      if (action === 'none') { pendingCreds.delete(ctx.tabId!); return none; }
      return { action, username: p.username, host: new URL(p.origin).hostname };
    },

    'credentials.commit': async ({ accept }, ctx) => {
      const p = pendingFor(ctx);
      if (ctx.kind !== 'content' || ctx.tabId === undefined) throw new Error('not authorized');
      pendingCreds.delete(ctx.tabId); // one-shot, whatever the answer
      if (!accept || !p || !sameSite(p.origin, ctx.origin)) return { saved: 'none' as const };
      const r = await resolveCred(p);
      if (r.action === 'none') return { saved: 'none' as const };
      if (r.action === 'update' && r.item) {
        await store.updateItem(r.item.id, (it) => {
          const f = loginField(it, 'password');
          if (f) f.value = p.password;
          else (it.sections[0] ?? it.sections[it.sections.push({ id: 'main', fields: [] }) - 1]!).fields.push({ id: 'password', label: 'Password', kind: 'password', value: p.password, concealed: true });
          return it;
        });
        sync.schedule();
        return { saved: 'updated' as const };
      }
      const host = new URL(p.origin).hostname.replace(/^www\./, '');
      await store.saveItem({
        id: '', type: 'login', title: host, vaultId: '', tags: [], favorite: false, archived: false, trashed: false,
        createdAt: 0, updatedAt: 0, uris: [{ href: p.origin, match: 'host' }],
        sections: [{ id: 'main', fields: [
          { id: 'username', label: 'Username', kind: 'text', value: p.username },
          { id: 'password', label: 'Password', kind: 'password', value: p.password, concealed: true },
        ] }],
      });
      sync.schedule();
      return { saved: 'created' as const };
    },

    // Card/identity values are not origin-bound, so content senders get them only on secure origins.
    'fill.profiles': async (_req, ctx) => {
      requireSecureContent(ctx);
      const { inlineMenu } = await settingsIo.load();
      if (await neverFillFor(ctx)) return { items: [], inlineMenu };
      const metas = await store.listItems({});
      return {
        inlineMenu,
        items: metas
          .filter((m) => (m.type === 'creditCard' || m.type === 'identity') && !m.archived)
          .map((m) => ({ id: m.id, title: m.title, type: m.type as 'creditCard' | 'identity', ...(m.subtitle ? { subtitle: m.subtitle } : {}) })),
      };
    },

    'fill.profile': async ({ id }, ctx) => {
      requireSecureContent(ctx);
      if (await neverFillFor(ctx)) throw new Error('not authorized');
      const item = await store.getItem(id);
      if (!item || item.trashed || !PROFILE_TYPES.has(item.type)) throw new Error('not authorized');
      return { values: profileValues(item) };
    },

    'totp.now': async ({ id }, ctx) => {
      await requireItemForSender(id, ctx);
      const item = await store.getItem(id);
      const secret = item && itemOtp(item);
      if (!secret) return { code: null };
      try {
        return { ...totpNow(secret), ...(isHotp(secret) ? { hotp: true as const } : {}) };
      } catch {
        return { code: null };
      }
    },

    // the counter is saved before the code is shown: a server never accepts the same one twice
    'totp.next': async ({ id }) => {
      let code: string | null = null;
      await store.updateItem(id, (item) => {
        const secret = itemOtp(item);
        if (!secret || !isHotp(secret)) return null;
        const u = new URL(secret.trim());
        u.searchParams.set('counter', String(parseOtpauth(secret).counter + 1));
        const next = u.toString();
        code = totpNow(next).code;
        const sections = item.sections.map((s) => ({ ...s, fields: s.fields.map((f) => (f.value === secret ? { ...f, value: next } : f)) }));
        return { ...item, sections, ...(item.totp === secret ? { totp: next } : {}) };
      }, { noHistory: true });
      if (code !== null) sync.schedule();
      return { code };
    },

    'generator.password': async (opts) => ({ password: generate(opts) }),

    'vaults.list': async () => ({ vaults: await store.listVaults() }),

    'settings.get': async () => ({ settings: await settingsIo.load() }),

    'settings.set': async ({ patch }) => {
      const next = mergeSettings(await settingsIo.load(), patch);
      await settingsIo.save(next);
      deps.onSettingsChanged?.(next);
      return { ok: true };
    },

    'tab.scale': async (_req, ctx) => {
      if (ctx.kind !== 'content' || ctx.tabId === undefined) return { dpr: null };
      const dpr: unknown = await chrome.tabs.sendMessage(ctx.tabId, { type: 'pv:scale' }, { frameId: 0 }).catch(() => null);
      return { dpr: typeof dpr === 'number' ? dpr : null };
    },

    'passkey.cancel': async ({ requestId }, ctx) => {
      if (typeof requestId === 'string') cancelConsent(requestKey(ctx, requestId));
      return { ok: true };
    },

    'passkey.create': async ({ origin: payloadOrigin, options, frame: reported, requestId }, ctx) => {
      if (withoutClick(options)) return { ok: false, error: 'declined' };
      const frame = frameOf(ctx, reported);
      const by = askedBy(ctx, frame, requestId);
      try {
        const origin = originFor(ctx, payloadOrigin);
        const opts = options as CreationOptionsJSON;
        const rpId = resolveRpId(opts.rp.id, origin);
        const wasLocked = store.state().state !== 'unlocked';
        if (wasLocked && !(await unlockViaConsent({ ...by, kind: 'create', rpId, origin, accountLabel: opts.user?.name || opts.user?.displayName || undefined }))) {
          return { ok: false, error: 'declined' };
        }
        const consent = wasLocked ? preApproved : await askConsent(
          stripUndefined<ConsentRequest>({
            ...by,
            id: crypto.randomUUID(),
            kind: 'create',
            rpId,
            origin,
            accountLabel: opts.user?.name || opts.user?.displayName || undefined,
            userVerification: opts.authenticatorSelection?.userVerification as string | undefined,
          }),
        );
        if (!consent.approved) return { ok: false, error: 'declined' };
        const realVerified = wasLocked || (await verifyConsent(consent));
        if (opts.authenticatorSelection?.userVerification === 'required' && !realVerified) {
          return { ok: false, error: 'declined' };
        }
        const existing = opts.excludeCredentials?.length ? await existingPasskeyIds(rpId) : [];
        const res = await createCredential(opts, origin, {
          uv: realVerified,
          frame,
          existingCredentialIds: existing,
        });
        const record: PasskeyRecord = { ...res.record, privateKey: toB64url(res.privateKeyPkcs8) };
        res.privateKeyPkcs8.fill(0);
        const vaults = await store.listVaults();
        const vaultId = vaults[0]?.id ?? 'default';
        const rpName = opts.rp.name || record.rpId;
        const title = record.userName ? `${rpName} — ${record.userName}` : rpName;
        const item: VaultItem = {
          id: crypto.randomUUID(), type: 'passkey', title, vaultId,
          tags: [], favorite: false, archived: false, trashed: false,
          createdAt: Date.now(), updatedAt: Date.now(),
          uris: [{ href: origin, match: 'host' }], sections: [], passkey: record,
        };
        await store.saveItem(item);
        sync.schedule();
        return { ok: true, credential: res.credential };
      } catch (e) {
        // L2: fixed error set only; no internal text reaches the page.
        // InvalidStateError tells the site "already registered" (the user has just agreed to the request).
        if (e instanceof PasskeyError && e.code === 'InvalidStateError') return { ok: false, error: 'InvalidStateError' };
        return { ok: false, error: isDeclined(e) ? 'declined' : 'error' };
      }
    },

    'passkeys.list': async () => {
      const passkeys = [];
      for (const m of await store.listItems({ type: 'passkey' })) {
        const pk = (await store.getItem(m.id))?.passkey;
        if (!pk) continue;
        passkeys.push({ id: m.id, title: m.title, rpId: pk.rpId, userName: pk.userName, createdAt: pk.createdAt || m.createdAt });
      }
      passkeys.sort((a, b) => a.rpId.localeCompare(b.rpId) || a.userName.localeCompare(b.userName));
      return { passkeys };
    },

    'trash.list': async () => ({
      items: (await store.listItems({ includeTrashed: true })).filter((m) => m.trashed),
    }),

    'trash.restore': async ({ id }) => {
      const ok = await store.updateItem(id, (item) => (item.trashed ? { ...item, trashed: false } : null));
      if (ok) sync.schedule();
      return { ok };
    },

    // hard delete (tombstone, syncs): refuses anything not already in trash
    'trash.purge': async ({ id }) => {
      if (!(await store.getItem(id))?.trashed) return { ok: false };
      await store.deleteItem(id, true);
      sync.schedule();
      return { ok: true };
    },

    // tags live inside each item: rewrite every item (trash included) that carries the tag
    'tags.rename': async ({ from, to }) => {
      const src = typeof from === 'string' ? foldSearch(from.trim()) : '';
      const dst = typeof to === 'string' ? parseTags(to) : [];
      if (!src || dst.length !== 1 || dst[0]!.length > 40 || to.includes('\n')) return { ok: false, changed: 0, error: 'invalid' };
      return { ok: true, changed: await retag((tags) => tags.some((t) => foldSearch(t) === src) ? [...new Set(tags.map((t) => (foldSearch(t) === src ? dst[0]! : t)))] : null) };
    },
    'tags.delete': async ({ tag }) => {
      const t0 = typeof tag === 'string' ? foldSearch(tag.trim()) : '';
      if (!t0) return { ok: false, changed: 0 };
      return { ok: true, changed: await retag((tags) => (tags.some((t) => foldSearch(t) === t0) ? tags.filter((t) => foldSearch(t) !== t0) : null)) };
    },

    // re-reads the trash itself: a live item can never be purged this way
    'trash.empty': async () => {
      const trashed = (await store.listItems({ includeTrashed: true })).filter((m) => m.trashed);
      for (const m of trashed) await store.deleteItem(m.id, true);
      if (trashed.length) sync.schedule();
      return { purged: trashed.length };
    },

    'passkey.candidates': async ({ options }, ctx) => {
      if (ctx.kind !== 'content') throw new Error('not authorized');
      const opts = options as RequestOptionsJSON;
      let rpId: string;
      try { rpId = resolveRpId(opts.rpId, ctx.origin); } catch { return { items: [], error: 'declined' }; }
      const s = await settingsIo.load();
      if (store.state().state !== 'unlocked' || !s.inlineMenu || (await neverFillFor(ctx))) return { items: [] };
      return { items: (await passkeysFor(rpId, opts)).map((i) => ({ id: i.id, title: i.title, user: i.passkey!.userName })) };
    },

    'passkey.get': async ({ origin: payloadOrigin, options, frame: reported, requestId, itemId }, ctx) => {
      const picked = typeof itemId === 'string';
      if (withoutClick(options) && !picked) return { ok: false, error: 'declined' };
      const frame = frameOf(ctx, reported);
      const by = askedBy(ctx, frame, requestId);
      const wasLocked = store.state().state !== 'unlocked';
      try {
        const origin = originFor(ctx, payloadOrigin);
        const opts = options as RequestOptionsJSON;
        const rpId = resolveRpId(opts.rpId, origin);
        if (wasLocked && !(await unlockViaConsent({ ...by, kind: 'get', rpId, origin }))) return { ok: false, error: 'declined' };
        const found = (await passkeysFor(rpId, opts)).filter((i) => !picked || i.id === itemId);
        let chosen = found[0];
        // Nothing to offer: decline without a prompt so the page falls back to its native authenticator.
        if (!chosen?.passkey) return { ok: false, error: 'declined' };
        // the unlock window could not list accounts yet: with several, ask which one
        // a pick in the menu is the approval; only a site that demands verification still needs the password
        const settled = wasLocked ? found.length === 1 : picked && opts.userVerification !== 'required';
        const consent = settled ? preApproved : await askConsent(
          stripUndefined<ConsentRequest>({
            ...by,
            ...(found.length > 1 ? { accounts: found.map((i) => ({ id: i.id, label: i.passkey!.userName || i.title })) } : {}),
            id: crypto.randomUUID(),
            kind: 'get',
            rpId,
            origin,
            accountLabel: chosen.passkey.userName || chosen.title,
            userVerification: wasLocked ? undefined : opts.userVerification,
          }),
        );
        if (!consent.approved) return { ok: false, error: 'declined' };
        chosen = found.find((i) => i.id === consent.accountId) ?? chosen;
        const rec = chosen.passkey!;
        const realVerified = wasLocked || (!settled && (await verifyConsent(consent)));
        if (opts.userVerification === 'required' && !realVerified) return { ok: false, error: 'declined' };
        const pkBytes = fromB64url(rec.privateKey);
        let result;
        try {
          result = await getAssertion(
            opts, origin,
            {
              credentialId: rec.credentialId, rpId: rec.rpId,
              userHandle: rec.userHandle, signCount: rec.signCount, backedUp: rec.backedUp, privateKeyPkcs8: pkBytes,
            },
            { uv: realVerified, frame },
          );
        } finally {
          pkBytes.fill(0);
        }
        // M3: platform passkeys report signCount 0; do NOT persist a counter via
        // saveItem (it would snapshot the private key into history on every login).
        return { ok: true, assertion: result.assertion };
      } catch (e) {
        return { ok: false, error: isDeclined(e) ? 'declined' : 'error' };
      }
    },

    'items.import': async ({ items }) => {
      const vaults = await store.listVaults();
      const vaultId = vaults[0]?.id ?? 'default';
      // items already in the vault (or earlier in this file) with identical content are skipped:
      // importing the same export twice adds nothing. Keys hold secrets and stay in this worker.
      const seen = new Set<string>();
      const stored = new Map<string, string>();
      for (const m of await store.listItems()) {
        const it = await store.getItem(m.id);
        if (!it || it.trashed) continue;
        seen.add(contentKey(it));
        stored.set(contentKey(it), it.id);
      }
      let skipped = 0;
      let completed = 0;
      const fresh: VaultItem[] = [];
      // a vault over the server's limit would stop syncing altogether: files that do not fit stay out
      const filesLeft: string[] = [];
      let room = (await syncCreds()) ? MAX_PUSH_CHARS - pushBody((await store.exportBlob())!).length : Infinity;
      // of two identical copies in the file, the one in use counts, not the archived or deleted one
      const hidden = (i: VaultItem) => Number(!!i.archived || !!i.trashed);
      const sealedSize = (v: unknown) => (JSON.stringify(v).length * 4) / 3; // sealed: base64 again
      const bare = (i: VaultItem): VaultItem => ({ ...i, attachments: [] });
      const wanted: VaultItem[] = [];
      for (const raw of [...items].sort((a, b) => hidden(a) - hidden(b))) {
        const key = contentKey(raw);
        if (seen.has(key)) { skipped++; continue; }
        seen.add(key);
        wanted.push(raw);
        room -= sealedSize(bare(raw)) + 1000; // plus keys and list entry; the items come first, files get what is left
      }
      for (let raw of wanted) {
        const files = raw.attachments ?? [];
        if (files.length) {
          const bareKey = contentKey(bare(raw));
          if (sealedSize(files) > room) {
            filesLeft.push(...files.map((a) => `${raw.title}: ${a.name}`));
            if (seen.has(bareKey)) { skipped++; continue; } // an earlier import already left them out
            seen.add(bareKey);
            raw = bare(raw);
          } else {
            room -= sealedSize(files);
            // the copy whose files were left out before gets them now
            const id = stored.get(bareKey);
            stored.delete(bareKey);
            if (id && await store.updateItem(id, (cur) => (cur.attachments?.length ? null : { ...cur, attachments: files }))) { completed++; continue; }
          }
        }
        // M8: fresh id; drop caller-supplied history and timestamps.
        const { history: _h, createdAt: _c, updatedAt: _u, ...rest } = raw;
        const ts = Date.now();
        fresh.push({ ...rest, tags: parseTags(raw.tags), id: crypto.randomUUID(), vaultId, createdAt: ts, updatedAt: ts });
      }
      const imported = completed + (await store.saveItems(fresh)).length; // one storage write for all new items
      if (imported) sync.schedule();
      return { imported, skipped, ...(filesLeft.length ? { filesLeft } : {}) };
    },

    'account.info': async () => ({ ...(await account.info()), accountId: (await syncCreds())?.accountId ?? null }),
    'account.requestCode': ({ serverUrl, email }) => account.requestCode(serverUrl, email),
    'account.signup': ({ serverUrl, email, code, masterPassword }) => account.signup(serverUrl, email, code, masterPassword),
    // not serialized(): login ends in vault.unlock, which takes the unlock chain itself
    'account.login': async ({ serverUrl, email, masterPassword, secretKey }) => {
      const r = await account.login(serverUrl, email, masterPassword, secretKey);
      if (r.ok) deps.onStateChanged?.();
      return r;
    },
    // not serialized(): relogin re-keys through the store's own exclusive section, then syncs
    'account.relogin': ({ masterPassword }) => account.relogin(masterPassword),
    'account.signOutSync': async () => { await account.signOutSync(); return { ok: true as const }; },
    'account.signOutOthers': () => account.signOutOthers(),
    'sync.status': () => sync.status(),
    'sync.register': ({ serverUrl }) => sync.register(serverUrl),
    'sync.link': ({ serverUrl, accountId, token }) => sync.link(serverUrl, accountId, token),
    'sync.now': () => sync.now(),
    'sync.disable': async () => {
      await sync.disable();
      return { ok: true };
    },

    // Device-bound sealed blob only; the PRF key and master password never reach the background.
    'quickunlock.status': async () => ({ enabled: (await readQuick()) !== null }),

    'quickunlock.save': async ({ credentialId, prfSalt, sealed }) => {
      if (
        typeof credentialId !== 'string' || !credentialId ||
        typeof prfSalt !== 'string' || !prfSalt ||
        !sealed || typeof sealed.iv !== 'string' || typeof sealed.ct !== 'string'
      ) {
        throw new Error('invalid quick-unlock record');
      }
      await chrome.storage.local.set({
        [QUICK_KEY]: { credentialId, prfSalt, sealed: { iv: sealed.iv, ct: sealed.ct } },
      });
      return { ok: true as const };
    },

    'quickunlock.get': async () => {
      const q = await readQuick();
      return q ?? { credentialId: null, prfSalt: null, sealed: null };
    },

    'quickunlock.disable': async () => {
      await chrome.storage.local.remove(QUICK_KEY);
      return { ok: true as const };
    },

    'alias.status': async () => {
      if (store.state().state !== 'unlocked') return { configured: false, ready: false };
      const { saved, provider } = await aliasKey();
      const configured = !!saved && (saved.provider === null || saved.provider === provider);
      return { configured, ready: configured && provider !== 'none', ...(saved?.provider ? { keyFor: saved.provider } : {}) };
    },

    'alias.setKey': async ({ apiKey }) => {
      if (store.state().state !== 'unlocked') return { ok: false, error: 'locked' };
      if (typeof apiKey !== 'string' || apiKey.length > 512 || /\s/.test(apiKey.trim())) return { ok: false, error: 'invalid' };
      const { aliasProvider } = await settingsIo.load();
      await store.setAliasApiKey(apiKey.trim() ? (aliasProvider === 'none' ? '' : `${aliasProvider}\n`) + apiKey.trim() : null);
      return { ok: true };
    },

    'alias.generate': async ({ hostname }) => {
      if (store.state().state !== 'unlocked') return { ok: false, error: 'locked' };
      const { saved, provider: aliasProvider } = await aliasKey();
      // one company's key is never sent to the other
      if ((aliasProvider !== 'simplelogin' && aliasProvider !== 'addy') || saved?.provider !== aliasProvider) return { ok: false, error: 'not-configured' };
      const { key } = saved;
      const host = typeof hostname === 'string' && /^[a-z0-9.-]{1,253}$/i.test(hostname) ? hostname : undefined;
      try {
        return { ok: true, alias: await generateAlias(aliasProvider, key, host, doFetch as unknown as AliasFetchFn) };
      } catch (e) {
        return { ok: false, error: e instanceof AliasError ? e.code : 'network' };
      }
    },

'items.passwordUses': async ({ password, exceptId }) => {
      if (typeof password !== 'string' || !password || password.length > 1024) return { count: 0 };
      let count = 0;
      for (const m of await store.listItems({ includeTrashed: false })) {
        if (m.id === exceptId || (m.type !== 'login' && m.type !== 'password')) continue;
        const it = await store.getItem(m.id);
        const pw = it?.sections.flatMap((s) => s.fields).find((f) => f.kind === 'password' && f.value)?.value;
        if (pw === password) count++;
      }
      return { count };
    },

'watchtower.run': async ({ includeBreaches }) => {
      // listItems throws the typed locked error when the vault is locked
      const metas = await store.listItems({ includeTrashed: false });
      const items: VaultItem[] = [];
      for (const m of metas) {
        const it = await store.getItem(m.id);
        if (it && !it.trashed) items.push(it);
      }
      const report = includeBreaches
        ? await runAuditWithBreaches(items, (pw) => checkPwned(pw, doFetch, deps.hibpRangeUrl))
        : runAudit(items);
      return { report };
    },

    'watchtower.merge': async ({ ids }) => {
      if (!Array.isArray(ids) || ids.length < 2 || ids.length > 50 || ids.some((i) => typeof i !== 'string')) {
        return { ok: false, error: 'invalid' };
      }
      const items: VaultItem[] = [];
      for (const id of new Set(ids)) {
        const it = await store.getItem(id);
        if (!it || it.trashed) return { ok: false, error: 'not-found' };
        items.push(it);
      }
      // only merge what detection itself groups together; never arbitrary items
      const want = [...new Set(ids)].sort().join();
      if (!findDuplicates(items).some((g) => g.itemIds.slice().sort().join() === want)) {
        return { ok: false, error: 'not-duplicates' };
      }
      items.sort((a, b) => b.updatedAt - a.updatedAt);
      const [keep, ...rest] = items as [VaultItem, ...VaultItem[]];
      const { id } = keep;
      await store.updateItem(id, (cur) => mergeItems(cur, rest, Date.now()));
      // trash (soft delete) only after the merged item is saved, so a failure never loses data
      for (const r of rest) await store.deleteItem(r.id, false);
      sync.schedule();
      return { ok: true, id };
    },

    'clipboard.copied': async ({ seconds }) => {
      // L3: a non-finite/negative value falls back to the setting; it never cancels the clear.
      const valid = typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0;
      const want = valid ? seconds : (await settingsIo.load()).clipboardClearSeconds;
      const secs = typeof want === 'number' && Number.isFinite(want) && want >= 0 ? Math.min(want, 3600) : 0;
      clipboard.schedule(secs);
      return { ok: true };
    },
  };

  // M1: any call that observes a non-unlocked vault (autolock, idle, suspend) drops decrypted shares.
  for (const k of Object.keys(handlers)) {
    const fn = (handlers as unknown as Record<string, (req: unknown, ctx: SenderContext) => unknown>)[k];
    if (!fn) continue;
    (handlers as unknown as Record<string, unknown>)[k] = (req: unknown, ctx: SenderContext) => {
      if (store.state().state !== 'unlocked') clearPending();
      return fn(req, ctx);
    };
  }
  return handlers;
}

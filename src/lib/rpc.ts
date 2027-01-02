/**
 * Typed RPC bus between background worker (handler) and popup/options/content (callers).
 * This is the ONLY sanctioned cross-context channel. Add new methods to `RpcMap`;
 * never send untyped messages. The background registers one handler per key.
 */
import type { VaultItem, ItemMeta, Vault } from '@core/models/item';
import type { Settings } from '@core/models/settings';
import type { WatchtowerReport } from '@core/watchtower';

/** BroadcastChannel: another device's changes were just merged in, open lists reload */
export const SYNCED_CHANNEL = 'pv:synced';
/** BroadcastChannel: the vault was locked, open windows drop what they show */
export const LOCKED_CHANNEL = 'pv:locked';
export function announce(channel: string): void {
  const ch = new BroadcastChannel(channel);
  ch.postMessage(1);
  ch.close();
}

export type LockState = 'uninitialized' | 'locked' | 'unlocked';

/** One stored passkey as the manager screen sees it. */
export interface PasskeySummary { id: string; title: string; rpId: string; userName: string; createdAt: number }

/** method -> { req, res } */
export interface RpcMap {
  'vault.state':        { req: {};                               res: { state: LockState; itemCount: number } };
  /** failed: wrong master passwords tried since the last unlock (only when > 0) */
  'vault.unlock':       { req: { masterPassword: string };       res: { ok: boolean; error?: string; failed?: number } };
  /** the user is active in an extension page: start the auto-lock countdown over */
  'vault.active':       { req: {};                               res: { ok: true } };
  'vault.lock':         { req: {};                               res: { ok: true } };
  'vault.create':       { req: { masterPassword: string };       res: { ok: boolean; secretKey: string } };
  'items.list':         { req: { query?: string; vaultId?: string; tag?: string }; res: { items: ItemMeta[] } };
  'items.get':          { req: { id: string };                   res: { item: VaultItem | null } };
  'items.save':         { req: { item: VaultItem };              res: { ok: boolean; id: string } };
  'items.delete':       { req: { id: string; hard?: boolean };   res: { ok: boolean } };
  'items.forOrigin':    { req: { origin: string };               /** pages also get the autofill settings */ res: { items: ItemMeta[]; inlineMenu?: boolean; submit?: boolean } };
  'secret.reveal':      { req: { id: string; fieldId: string };  res: { value: string | null } };
  // --- card / identity autofill: list is metadata only; values are resolved in the background for ONE picked item ---
  'fill.profiles':      { req: {};                               res: { items: Array<{ id: string; title: string; type: 'creditCard' | 'identity'; subtitle?: string }>; inlineMenu: boolean } };
  'fill.profile':       { req: { id: string };                   res: { values: Partial<Record<ProfileKey, string>> } };
  // --- save/update prompt: the page never sees the password again; the background holds it per tab (2 min) ---
  'credentials.stage':   { req: { username: string; password: string }; res: { ok: true } };
  'credentials.pending': { req: {};                                   res: { action: 'new' | 'update' | 'none'; username: string; host: string } };
  'credentials.commit':  { req: { accept: boolean };                  res: { saved: 'created' | 'updated' | 'none' } };
  /** hotp: counter-based code: no countdown, `totp.next` moves to the following one */
  'totp.now':           { req: { id: string };                   res: { code: string; secondsLeft: number; hotp?: true } | { code: null } };
  'items.flag':         { req: { id: string; favorite?: boolean; archived?: boolean }; res: { ok: boolean } };
  'totp.next':          { req: { id: string };                   res: { code: string } | { code: null } };
  'generator.password': { req: GeneratorOptions;                 res: { password: string } };
  'vaults.list':        { req: {};                               res: { vaults: Vault[] } };
  // --- settings ---
  'settings.get':       { req: {};                               res: { settings: Settings } };
  'settings.set':       { req: { patch: Partial<Settings> };     res: { ok: true } };
  // --- passkeys (WebAuthn JSON crosses the boundary as opaque serializable data) ---
  'passkey.create':     { req: { origin: string; options: unknown; frame?: FrameContext; requestId?: string }; res: { ok: boolean; credential?: unknown; error?: string } };
  /** the page gave up (abort, navigation): close the window of that request */
  /** pixel ratio of the sender's tab (its top frame); a frame that draws much smaller than that was shrunk by the page around it */
  'tab.scale':          { req: {}; res: { dpr: number | null } };
  'passkey.cancel':     { req: { requestId: string }; res: { ok: true } };
  /** passkeys a page may be offered in the menu of a sign-in field; 'declined' = the request itself is not valid here */
  'passkey.candidates': { req: { options: unknown }; res: { items: Array<{ id: string; title: string; user: string }>; error?: string } };
  /** itemId: the user picked this one in the field's menu, which stands for the approval */
  'passkey.get':        { req: { origin: string; options: unknown; frame?: FrameContext; requestId?: string; itemId?: string }; res: { ok: boolean; assertion?: unknown; error?: string } };
  // --- passkey manager (extension pages only): public metadata, never the private key ---
  'passkeys.list':      { req: {};                               res: { passkeys: PasskeySummary[] } };
  // --- trash (extension pages only): metadata of soft-deleted items; restore / purge act only on trashed items ---
  'trash.list':         { req: {};                               res: { items: ItemMeta[] } };
  'trash.restore':      { req: { id: string };                   res: { ok: boolean } };
  'trash.purge':        { req: { id: string };                   res: { ok: boolean } };
  'trash.empty':        { req: {};                               res: { purged: number } };
  'tags.rename':        { req: { from: string; to: string };     res: { ok: boolean; changed: number; error?: string } };
  'tags.delete':        { req: { tag: string };                  res: { ok: boolean; changed: number } };
  // --- import ---
  'items.import':       { req: { items: VaultItem[] };           res: { imported: number; skipped: number; /** "item: file" left out to stay under the sync limit */ filesLeft?: string[] } };
  // --- sync (device-bound creds live in chrome.storage.local, never synced/logged) ---
  'sync.status':        { req: {};                               res: { enabled: boolean; configured: boolean; lastSyncAt?: number; lastError?: string } };
  'sync.register':      { req: { serverUrl: string };            res: { ok: boolean; accountId?: string; token?: string; error?: string } };
  'sync.link':          { req: { serverUrl: string; accountId: string; token: string }; res: { ok: boolean; error?: string } };
  'sync.now':           { req: {};                               res: { ok: boolean; error?: string } };
  'sync.disable':       { req: {};                               res: { ok: true } };
  'account.info':       { req: {};                               res: { email: string | null; serverUrl: string; accountId: string | null } };
  'account.requestCode': { req: { serverUrl: string; email: string }; res: { ok: boolean; error?: string } };
  'account.signup':     { req: { serverUrl: string; email: string; code: string; masterPassword: string }; res: { ok: boolean; error?: string } };
  'account.relogin':    { req: { masterPassword: string };       res: { ok: boolean; error?: string } };
  'account.signOutSync': { req: {};                              res: { ok: true } };
  'account.signOutOthers': { req: {};                            res: { ok: boolean; removed?: number; error?: string } };
  'account.login':      { req: { serverUrl: string; email: string; masterPassword: string; secretKey: string }; res: { ok: boolean; error?: string } };
  // --- clipboard: popup tells the worker a secret was copied so the worker clears it ---
  'clipboard.copied':   { req: { seconds?: number };             res: { ok: true } };
  // --- item history ---
  'items.history':      { req: { id: string };                   res: { versions: Array<{ at: number; index: number }> } };
  'items.restore':      { req: { id: string; index: number };    res: { ok: boolean } };
  'items.clearHistory': { req: { id: string };                   res: { ok: boolean; removed: number } };
  // --- one-time secure share link (item encrypted to a link key; server stores ciphertext, burns on view) ---
  'share.create':       { req: { itemId: string; expiresInSec?: number }; res: { ok: boolean; url?: string; error?: string } };
  // --- master password change (re-derives account key, re-wraps vault keys) ---
  'vault.changePassword': { req: { oldPassword: string; newPassword: string }; res: { ok: boolean; error?: string } };
  // --- encrypted file attachments (data sealed inside the item) ---
  'attach.add':         { req: { itemId: string; name: string; mime: string; dataB64: string }; res: { ok: boolean; attachmentId?: string; error?: string } };
  'attach.list':        { req: { itemId: string };            res: { attachments: Array<{ id: string; name: string; mime: string; size: number }> } };
  'attach.get':         { req: { itemId: string; attachmentId: string }; res: { dataB64: string | null; name?: string; mime?: string } };
  'attach.remove':      { req: { itemId: string; attachmentId: string }; res: { ok: boolean } };
  // --- account-to-account sharing (RSA-OAEP hybrid; server holds only ciphertext + public keys) ---
  /** ifChanged: nothing to do when this key is already published (two devices can settle on another one in a sync) */
  'account.ensureKeypair': { req: { ifChanged?: boolean };     res: { ok: boolean; publicKey?: string; error?: string } };
  'share.toAccount':    { req: { itemId: string; toAccountId: string }; res: { ok: boolean; error?: string } };
  'shares.inbox':       { req: {};                               res: { shares: Array<{ id: string; from: string; title: string }>; /** ids that cannot be opened with this account's key */ unreadable: string[] } };
  'shares.accept':      { req: { id: string };                   res: { ok: boolean; error?: string } };
  'shares.dismiss':     { req: { id: string };                   res: { ok: boolean } };
  // --- biometric / platform quick-unlock (WebAuthn PRF; master password sealed by a device-bound, biometric-gated key) ---
  'quickunlock.status': { req: {};                               res: { enabled: boolean } };
  'quickunlock.save':   { req: { credentialId: string; prfSalt: string; sealed: { iv: string; ct: string } }; res: { ok: true } };
  'quickunlock.get':    { req: {};                               res: { credentialId: string | null; prfSalt: string | null; sealed: { iv: string; ct: string } | null } };
  'quickunlock.disable':{ req: {};                               res: { ok: true } };
  // --- watchtower security dashboard (runs the audit over all items; breaches optional/online) ---
  'watchtower.run':     { req: { includeBreaches?: boolean };    res: { report: WatchtowerReport } };
  /** How many other live logins use this password (the editor's reuse hint); passwords never leave the background. */
  'items.passwordUses': { req: { password: string; exceptId?: string }; res: { count: number } };
  // merge one duplicate group: newest item keeps its values and absorbs the rest, which go to trash
  'watchtower.merge':   { req: { ids: string[] };                res: { ok: boolean; id?: string; error?: string } };
  // --- email alias (SimpleLogin / addy.io); the API key is write-only over RPC and sealed in the vault ---
  'alias.status':       { req: {};                               res: { configured: boolean; ready: boolean; /** the provider the saved key belongs to */ keyFor?: string } };
  'alias.setKey':       { req: { apiKey: string };               res: { ok: boolean; error?: string } };
  'alias.generate':     { req: { hostname?: string };            res: { ok: boolean; alias?: string; error?: string } };
  // --- emergency kit: retrieve the Secret Key + account id for a recovery document (unlocked only) ---
  'account.emergencyKit': { req: {};                             res: { secretKey: string | null; accountId: string | null } };
}

import type { ProfileKey } from '@core/vault/profile';

export interface GeneratorOptions {
  kind: 'password' | 'passphrase' | 'pin';
  length?: number;
  digits?: boolean;
  symbols?: boolean;
  uppercase?: boolean;
  avoidAmbiguous?: boolean;
  words?: number;
  separator?: string;
}

export type RpcMethod = keyof RpcMap;
export type RpcReq<M extends RpcMethod> = RpcMap[M]['req'];
export type RpcRes<M extends RpcMethod> = RpcMap[M]['res'];

export interface RpcEnvelope<M extends RpcMethod = RpcMethod> {
  __passvault: true;
  method: M;
  payload: RpcReq<M>;
  /** where a page is now: a single-page app changes its address without the browser telling the background */
  href?: string;
}

/** Caller side — used by popup/options/content. Rejects when the background reports an error (locked vault, full disk...). */
export async function rpc<M extends RpcMethod>(method: M, payload: RpcReq<M>): Promise<RpcRes<M>> {
  const env: RpcEnvelope<M> = { __passvault: true, method, payload, href: globalThis.location?.href };
  const r: unknown = await chrome.runtime.sendMessage(env);
  // the router answers a failed call with { __passvault_error, error } (src/background/router.ts)
  if (typeof r === 'object' && r !== null && '__passvault_error' in r) throw new Error(String((r as { error?: unknown }).error ?? 'error'));
  return r as RpcRes<M>;
}

/**
 * Trusted sender context derived by the router from chrome.runtime.MessageSender.
 * Never built from payload data; only the path of `url` is the page's own word.
 */
export type SenderContext =
  | { kind: 'extension' }
  | { kind: 'content'; /** origin derived from sender.url */ origin: string; /** the page's address, on that origin */ url?: string; tabId?: number; frameId?: number };

/** Where a passkey request comes from: embedded in another site? */
export interface FrameContext { crossOrigin: boolean; topOrigin?: string }

/** Handler registry type — background implements one fn per method. */
export type RpcHandlers = {
  [M in RpcMethod]: (req: RpcReq<M>, ctx: SenderContext) => Promise<RpcRes<M>>;
};

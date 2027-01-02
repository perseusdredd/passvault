import type { RpcEnvelope, RpcHandlers, RpcMethod, RpcRes, SenderContext } from '@/lib/rpc';

export interface RpcErrorResponse {
  __passvault_error: true;
  error: string;
  /** true when the failure was because the vault is locked */
  locked: boolean;
}

export type DispatchResult = RpcRes<RpcMethod> | RpcErrorResponse;

export function isRpcError(r: unknown): r is RpcErrorResponse {
  return typeof r === 'object' && r !== null && (r as RpcErrorResponse).__passvault_error === true;
}

export function isEnvelope(x: unknown): x is RpcEnvelope {
  return (
    typeof x === 'object' &&
    x !== null &&
    (x as { __passvault?: unknown }).__passvault === true &&
    typeof (x as { method?: unknown }).method === 'string'
  );
}

/** The only methods a content-script sender may call. Everything else is extension-pages only. */
export const CONTENT_ALLOWED: ReadonlySet<string> = new Set<RpcMethod>([
  'items.forOrigin',
  'secret.reveal',
  'totp.now',
  'credentials.stage',
  'credentials.pending',
  'credentials.commit',
  'fill.profiles',
  'fill.profile',
  'passkey.create',
  'passkey.get',
  'passkey.cancel',
  'tab.scale',
  'passkey.candidates',
  'generator.password',
]);

const NOT_AUTHORIZED = 'not authorized';

function authzError(): RpcErrorResponse {
  return { __passvault_error: true, error: NOT_AUTHORIZED, locked: false };
}

/**
 * Classify a chrome MessageSender into a trusted SenderContext, or null if it
 * cannot be trusted (unknown url, opaque origin, foreign extension).
 */
export function classifySender(
  sender: chrome.runtime.MessageSender | undefined,
  extensionBaseUrl: string,
  href?: unknown,
): SenderContext | null {
  if (!sender || typeof sender.url !== 'string' || !sender.url) return null;
  // Extension pages (popup/options). Content scripts report the PAGE url, so a
  // url under our own chrome-extension:// origin cannot come from a web page.
  if (extensionBaseUrl && sender.url.startsWith(extensionBaseUrl)) {
    if (sender.id && typeof chrome !== 'undefined' && chrome.runtime?.id && sender.id !== chrome.runtime.id) return null;
    return { kind: 'extension' };
  }
  if (!sender.tab) return null;
  try {
    const origin = new URL(sender.url).origin;
    if (!origin || origin === 'null') return null;
    // a sandboxed document keeps the site's address but not its origin: it must not get the site's logins
    if (typeof sender.origin === 'string' && sender.origin !== origin) return null;
    const now = typeof href === 'string' && URL.canParse(href) && new URL(href).origin === origin ? href : sender.url;
    const ctx: SenderContext = { kind: 'content', origin, url: now };
    if (sender.tab.id !== undefined) ctx.tabId = sender.tab.id;
    if (sender.frameId !== undefined) ctx.frameId = sender.frameId;
    return ctx;
  } catch {
    return null;
  }
}

/**
 * Pure dispatcher: never throws, never logs payloads.
 * `sender` is the trusted context; when absent the call is refused (fail closed).
 * Tests synthesize `{ kind: 'extension' }` or `{ kind: 'content', origin }`.
 */
export async function dispatch(
  handlers: RpcHandlers,
  env: unknown,
  sender?: SenderContext | null,
): Promise<DispatchResult> {
  if (!isEnvelope(env)) return { __passvault_error: true, error: 'invalid envelope', locked: false };
  if (!sender) return authzError();
  const method = env.method;
  const fn = Object.prototype.hasOwnProperty.call(handlers, method)
    ? (handlers[method] as unknown as (req: unknown, ctx: SenderContext) => Promise<DispatchResult>)
    : undefined;
  if (!fn) return { __passvault_error: true, error: 'unknown method', locked: false };
  if (sender.kind === 'content' && !CONTENT_ALLOWED.has(method)) return authzError();
  const isPasskey = method.startsWith('passkey.');
  try {
    return await fn(env.payload ?? {}, sender);
  } catch (e) {
    if (isPasskey) {
      // L2: never leak internal exception text or lock state to page-facing methods.
      return { __passvault_error: true, error: 'error', locked: false };
    }
    const msg = e instanceof Error ? e.message : 'internal error';
    // Content senders get no internal strings either.
    if (sender.kind === 'content') {
      return { __passvault_error: true, error: 'error', locked: msg === 'vault is locked' };
    }
    return { __passvault_error: true, error: msg, locked: msg === 'vault is locked' };
  }
}

/**
 * Register the chrome.runtime.onMessage listener. Returns an unregister function.
 * Calls wait for `ready` (the store loaded from disk); when that fails they get an error, not a wrong state.
 */
export function registerRouter(handlers: RpcHandlers, ready: Promise<unknown> = Promise.resolve()): () => void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return () => {};
  const listener = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (r: unknown) => void,
  ): boolean => {
    if (!isEnvelope(message)) return false; // not ours
    const ctx = classifySender(sender, chrome.runtime.getURL(''), message.href);
    void ready.then(
      () => dispatch(handlers, message, ctx),
      (): RpcErrorResponse => ({ __passvault_error: true, error: 'storage unavailable', locked: false }),
    ).then(sendResponse);
    return true; // async response
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}

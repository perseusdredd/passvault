/**
 * H2: passkey consent orchestration. Opens an extension-origin popup per request and
 * resolves with the user's decision. Pages cannot reach it: only messages whose sender
 * URL is the consent page are honoured (see registerConsentListener).
 */
import { CONSENT_PATH, type ConsentMessage, type ConsentRequest, type ConsentResult } from '@/lib/consent';

export const CONSENT_TIMEOUT_MS = 60_000;

export interface ConsentEnv {
  /** open the consent window; resolves its id (if known) */
  openWindow(request: ConsentRequest): Promise<number | undefined>;
  closeWindow(windowId: number): Promise<void> | void;
  timeoutMs: number;
}

interface Pending {
  request: ConsentRequest;
  resolve: (r: ConsentResult) => void;
  timer: ReturnType<typeof setTimeout>;
  windowId?: number;
  env: ConsentEnv;
}

const pending = new Map<string, Pending>();

/** M5: per-origin consent rate limit (one open prompt per origin, capped per minute). */
export const CONSENT_MAX_PER_MINUTE = 5;
const recentByOrigin = new Map<string, number[]>();

function rateLimited(origin: string, nowMs: number): boolean {
  for (const p of pending.values()) if (p.request.origin === origin) return true;
  const recent = (recentByOrigin.get(origin) ?? []).filter((t) => nowMs - t < 60_000);
  if (recent.length >= CONSENT_MAX_PER_MINUTE) {
    recentByOrigin.set(origin, recent);
    return true;
  }
  recent.push(nowMs);
  recentByOrigin.set(origin, recent);
  if (recentByOrigin.size > 500) {
    for (const [o, ts] of recentByOrigin) if (!ts.some((t) => nowMs - t < 60_000)) recentByOrigin.delete(o);
  }
  return false;
}

/** test helper */
export function resetConsentRateLimit(): void {
  recentByOrigin.clear();
}

export const chromeConsentEnv: ConsentEnv = {
  async openWindow(request) {
    const url = `${chrome.runtime.getURL(CONSENT_PATH)}?id=${encodeURIComponent(request.id)}`;
    const w = await chrome.windows.create({ url, type: 'popup', width: 420, height: 520 });
    return w?.id;
  },
  async closeWindow(id) {
    try {
      await chrome.windows.remove(id);
    } catch {
      /* already closed */
    }
  },
  timeoutMs: CONSENT_TIMEOUT_MS,
};

const deny = (id: string): ConsentResult => ({ id, approved: false, verified: false });

function settle(id: string, result: ConsentResult, closeWindow: boolean): void {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  clearTimeout(p.timer);
  if (closeWindow && p.windowId !== undefined) void p.env.closeWindow(p.windowId);
  p.resolve(result);
}

export function requestConsent(req: ConsentRequest, env: ConsentEnv = chromeConsentEnv): Promise<ConsentResult> {
  return new Promise<ConsentResult>((resolve) => {
    if (pending.has(req.id)) return resolve(deny(req.id));
    if (rateLimited(req.origin, Date.now())) return resolve(deny(req.id));
    const timer = setTimeout(() => settle(req.id, deny(req.id), true), env.timeoutMs);
    pending.set(req.id, { request: req, resolve, timer, env });
    env.openWindow(req).then(
      (windowId) => {
        const p = pending.get(req.id);
        if (!p) {
          if (windowId !== undefined) void env.closeWindow(windowId);
          return;
        }
        if (windowId !== undefined) p.windowId = windowId;
      },
      () => settle(req.id, deny(req.id), false),
    );
  });
}

/** Pure message handler. Returns a reply for 'pull', undefined otherwise. */
export function handleConsentMessage(msg: unknown): ConsentMessage | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as {
    __pvConsent?: unknown;
    id?: unknown;
    result?: { id?: unknown; accountId?: unknown; approved?: unknown; verified?: unknown; password?: unknown };
  };
  if (m.__pvConsent === 'pull' && typeof m.id === 'string') {
    const p = pending.get(m.id);
    return p ? { __pvConsent: 'request', request: p.request } : undefined;
  }
  if (m.__pvConsent === 'result' && m.result && typeof m.result.id === 'string') {
    const approved = m.result.approved === true;
    // UV only counts alongside an approval
    // The password is only forwarded (approved, non-empty string) for the handler to VERIFY; never stored/logged here.
    const pw = m.result.password;
    const result: ConsentResult = { id: m.result.id, approved, verified: approved && m.result.verified === true };
    if (approved && typeof pw === 'string' && pw.length > 0 && pw.length <= 4096) result.password = pw;
    if (approved && typeof m.result.accountId === 'string') result.accountId = m.result.accountId;
    settle(m.result.id, result, true);
  }
  return undefined;
}

/** The page took its request back: close the window, nothing is approved. */
export function cancelConsent(requestId: string): void {
  for (const [id, p] of pending) if (p.request.requestId === requestId) settle(id, deny(id), true);
}

/** A user closing the window without deciding is a denial. */
export function handleWindowRemoved(windowId: number): void {
  for (const [id, p] of pending) {
    if (p.windowId === windowId) settle(id, deny(id), false);
  }
}

export function pendingCount(): number {
  return pending.size;
}

/** chrome.runtime.onMessage + windows.onRemoved wiring. Returns an unregister function. */
export function registerConsentListener(): () => void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return () => {};
  const consentUrl = chrome.runtime.getURL(CONSENT_PATH);
  const listener = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (r: unknown) => void,
  ): boolean => {
    if (typeof message !== 'object' || message === null || !('__pvConsent' in message)) return false;
    // only our own consent page (never a content script, whose sender.url is the web page)
    if (sender.id !== chrome.runtime.id || !sender.url || !sender.url.startsWith(consentUrl)) return false;
    const reply = handleConsentMessage(message);
    if (reply) sendResponse(reply);
    return false;
  };
  chrome.runtime.onMessage.addListener(listener);
  const onRemoved = (id: number) => handleWindowRemoved(id);
  chrome.windows?.onRemoved?.addListener(onRemoved);
  return () => {
    chrome.runtime.onMessage.removeListener(listener);
    chrome.windows?.onRemoved?.removeListener(onRemoved);
  };
}

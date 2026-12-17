/**
 * Safe wrapper around rpc(): never throws, never logs payloads/values.
 * The popup holds no keys; it only forwards requests and renders replies.
 */
import { rpc } from '@/lib/rpc';
import type { RpcMethod, RpcReq, RpcRes } from '@/lib/rpc';
import { DEFAULT_LOCALE } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n';
import { t } from './strings';

let apiLocale: Locale = DEFAULT_LOCALE;
/** Set by the LocaleProvider so error text from this module matches the UI language. */
export function setApiLocale(l: Locale): void { apiLocale = l; }

export type Result<T> = { ok: true; data: T } | { ok: false; error: string };

export async function call<M extends RpcMethod>(method: M, payload: RpcReq<M>): Promise<Result<RpcRes<M>>> {
  try {
    const data = await rpc(method, payload);
    if (data === undefined || data === null) {
      return { ok: false, error: t('common.serviceDown', apiLocale) };
    }
    return { ok: true, data };
  } catch (e) {
    const msg = e instanceof Error ? e.message : t('common.requestFailed', apiLocale);
    return { ok: false, error: msg };
  }
}

/** Best-effort clipboard write; clears it after `clearAfterMs` if unchanged. */
export async function copyText(text: string, clearAfterMs = 30_000): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    // Reliable clear: the background worker owns a timer (offscreen doc) that
    // survives the popup closing, and honors settings.clipboardClearSeconds (M7).
    void rpc('clipboard.copied', {}).catch(() => { /* background may be unavailable */ });
    if (clearAfterMs > 0) {
      window.setTimeout(() => {
        navigator.clipboard.readText().then((cur) => {
          if (cur === text) void navigator.clipboard.writeText('');
        }).catch(() => { /* clipboard read not permitted; leave as is */ });
      }, clearAfterMs);
    }
    return true;
  } catch {
    return false;
  }
}

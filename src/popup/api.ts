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

/** Best-effort clipboard write. The background clears it after `clearSeconds`, by default settings.clipboardClearSeconds (0 = never). */
export async function copyText(text: string, clearSeconds?: number): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    void rpc('clipboard.copied', clearSeconds === undefined ? {} : { seconds: clearSeconds }).catch(() => { /* background may be unavailable */ });
    return true;
  } catch {
    return false;
  }
}

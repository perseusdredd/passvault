import type { B64 } from '@core/crypto/types';
import type { AccountBlob, BlobStorage } from './types';

const BLOB_KEY = 'pv:blob';
const SK_KEY = 'pv:sk';

function area(): chrome.storage.LocalStorageArea {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    throw new Error('chrome.storage.local is unavailable in this context');
  }
  return chrome.storage.local;
}

/** BlobStorage backed by chrome.storage.local. */
export class ChromeBlobStorage implements BlobStorage {
  async loadBlob(): Promise<AccountBlob | null> {
    const r = await area().get(BLOB_KEY);
    const v = (r as Record<string, unknown>)[BLOB_KEY];
    return v ? (v as AccountBlob) : null;
  }
  async saveBlob(blob: AccountBlob): Promise<void> {
    await area().set({ [BLOB_KEY]: blob });
  }
  async loadSecretKey(): Promise<B64 | null> {
    const r = await area().get(SK_KEY);
    const v = (r as Record<string, unknown>)[SK_KEY];
    return typeof v === 'string' ? v : null;
  }
  async saveSecretKey(sk: B64): Promise<void> {
    await area().set({ [SK_KEY]: sk });
  }
  async clear(): Promise<void> {
    await area().remove([BLOB_KEY, SK_KEY]);
  }
}

import type { ItemType, Uri, VaultItem } from '@core/models/item';

export interface Draft { id: string | null; type: ItemType; item: VaultItem; totp: string; tags: string; initial: string; stored: Uri[] }
/** Unsaved edits of an editor that was closed by a lock or by opening Settings, not by the user. In this page's memory only, like the edits were. */
export const draft: { kept: Draft | null } = { kept: null };

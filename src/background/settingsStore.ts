import { DEFAULT_SETTINGS, type Settings } from '@core/models/settings';

const KEY = 'pv:settings';

function area(): chrome.storage.LocalStorageArea | null {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  return chrome.storage.local;
}

export function mergeSettings(base: Settings, patch: Partial<Settings> | undefined): Settings {
  if (!patch) return { ...base, neverFillSites: [...base.neverFillSites], sync: { ...base.sync } };
  const sites = patch.neverFillSites;
  const neverFillSites = Array.isArray(sites)
    ? sites.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 253)).slice(0, 500)
    : [...base.neverFillSites];
  return { ...base, ...patch, neverFillSites, sync: { ...base.sync, ...(patch.sync ?? {}) } };
}

export async function loadSettings(): Promise<Settings> {
  const a = area();
  if (!a) return mergeSettings(DEFAULT_SETTINGS, undefined);
  const r = (await a.get(KEY)) as Record<string, unknown>;
  const stored = r[KEY];
  const patch = stored && typeof stored === 'object' ? (stored as Partial<Settings>) : undefined;
  return mergeSettings(DEFAULT_SETTINGS, patch);
}

export async function saveSettings(settings: Settings): Promise<void> {
  const a = area();
  if (!a) return;
  await a.set({ [KEY]: settings });
}

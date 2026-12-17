/** Tiny async key/value over a chrome.storage area, with an in-memory fallback (tests / missing API). */
export interface Kv {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

type AreaName = 'local' | 'session';

function areaOf(name: AreaName): chrome.storage.StorageArea | null {
  if (typeof chrome === 'undefined' || !chrome.storage) return null;
  return (chrome.storage[name] as chrome.storage.StorageArea | undefined) ?? null;
}

export function memoryKv(): Kv {
  const m = new Map<string, unknown>();
  return {
    get: async <T>(k: string) => (m.has(k) ? (structuredClone(m.get(k)) as T) : undefined),
    set: async (k, v) => void m.set(k, structuredClone(v)),
    remove: async (k) => void m.delete(k),
  };
}

/** Resolves the chrome area lazily on every call so it follows a (re)installed fake in tests. */
export function chromeKv(name: AreaName): Kv {
  const fallback = memoryKv();
  return {
    async get<T>(key: string) {
      const a = areaOf(name);
      if (!a) return fallback.get<T>(key);
      const r = (await a.get(key)) as Record<string, unknown>;
      return r[key] as T | undefined;
    },
    async set(key, value) {
      const a = areaOf(name);
      if (!a) return fallback.set(key, value);
      await a.set({ [key]: value });
    },
    async remove(key) {
      const a = areaOf(name);
      if (!a) return fallback.remove(key);
      if (typeof a.remove === 'function') await a.remove(key);
      else await a.set({ [key]: undefined });
    },
  };
}

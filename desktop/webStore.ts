/**
 * Web app storage: one value in IndexedDB. localStorage, used before, ends at about 5 MB, which one attached scan can fill.
 */
const KEY = 'pv:chrome-storage';
/** set once the vault has moved: from then on a database that does not open is an error, not an empty vault */
const MOVED = 'pv:idb';

const settled = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error ?? new Error('storage error'));
});

export async function openWebStore(): Promise<{ load(): Promise<string>; save(s: string): Promise<void> }> {
  let db: IDBDatabase;
  try {
    const req = indexedDB.open('passvault', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    db = await settled(req);
  } catch (e) {
    if (localStorage.getItem(MOVED)) throw e;
    return { load: async () => localStorage.getItem(KEY) ?? '{}', save: async (s) => localStorage.setItem(KEY, s) }; // some private windows
  }
  // writes end in the order they were started; done only once it is on disk
  const save = (s: string) => new Promise<void>((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite', { durability: 'strict' });
    tx.objectStore('kv').put(s, KEY);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('storage error'));
  });
  const load = async () => {
    const stored = (await settled(db.transaction('kv').objectStore('kv').get(KEY))) as string | undefined;
    const old = localStorage.getItem(KEY);
    if (stored !== undefined) {
      if (old !== null) localStorage.removeItem(KEY); // a move that was cut off after its first step
      return stored;
    }
    if (old === null) return '{}';
    await save(old);
    localStorage.setItem(MOVED, '1');
    localStorage.removeItem(KEY);
    return old;
  };
  return { load, save: async (s) => { await save(s); localStorage.setItem(MOVED, '1'); } };
}

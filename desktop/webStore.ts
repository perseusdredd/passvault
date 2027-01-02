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

const openDb = () => {
  const req = indexedDB.open('passvault', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('kv');
  return settled(req);
};

/** The worker of a build that only knows localStorage still answers offline visits with that build's page. web/sw.ts answers since. */
async function oldPageStillServed(): Promise<boolean> {
  const worker = typeof navigator === 'undefined' ? undefined : (await navigator.serviceWorker?.getRegistration().catch(() => undefined))?.active;
  if (!worker) return false;
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(false); };
    setTimeout(() => { port1.close(); resolve(true); }, 1000);
    worker.postMessage('pv:store?', [port2]);
  });
}

export async function openWebStore(): Promise<{ load(): Promise<string>; save(s: string): Promise<void> }> {
  const local = { load: async () => localStorage.getItem(KEY) ?? '{}', save: async (s: string) => localStorage.setItem(KEY, s) };
  let db: IDBDatabase;
  try {
    db = await openDb();
  } catch (e) {
    if (localStorage.getItem(MOVED)) throw e;
    return local; // some private windows
  }
  // the browser may drop the connection of an app that was in the background (iOS does): open it again, once
  const withDb = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (e) {
      if ((e as Error | null)?.name === 'QuotaExceededError') throw e;
      db = await openDb();
      return run();
    }
  };
  // done only once it is on disk
  const put = (key: string, s: string) => withDb(() => new Promise<void>((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite', { durability: 'strict' });
    tx.objectStore('kv').put(s, key);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('storage error'));
  }));
  // one write after the other: a repeated one must not land on top of a newer one
  let last: Promise<void> = Promise.resolve();
  const save = (s: string) => (last = last.catch(() => {}).then(() => put(KEY, s)));
  let notYet = false; // the vault stays in localStorage for this visit
  const load = async () => {
    const stored = await withDb(() => settled<string | undefined>(db.transaction('kv').objectStore('kv').get(KEY)));
    const old = localStorage.getItem(KEY);
    if (stored !== undefined) {
      if (old !== null) { // a move that was cut off after its first step, or an older build that ran in between: its vault is kept aside
        if (old !== stored) await put(`${KEY}:aside`, old);
        localStorage.removeItem(KEY);
      }
      return stored;
    }
    notYet = await oldPageStillServed();
    if (notYet || old === null) return old ?? '{}';
    await save(old);
    localStorage.setItem(MOVED, '1');
    localStorage.removeItem(KEY);
    return old;
  };
  return { load, save: async (s) => { if (notYet) return local.save(s); await save(s); localStorage.setItem(MOVED, '1'); } };
}

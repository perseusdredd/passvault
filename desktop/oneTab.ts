/**
 * Web app: one live tab per browser. Every tab keeps the whole vault storage in memory and writes it back as a
 * whole, so a second tab would overwrite what the first one saved.
 */
type Locks = { request(name: string, opts: object, cb: (lock: unknown) => Promise<void> | void): Promise<unknown> };

/** True when this tab may run. `take` ends the other tab's claim; that tab then gets `onLost`. */
export function claimTab(locks: Locks | undefined, take: boolean, onLost: () => void): Promise<boolean> {
  if (!locks) return Promise.resolve(true); // old browser: as before
  return new Promise((resolve) => {
    let held = false;
    locks.request('pv-app', take ? { steal: true } : { ifAvailable: true }, (lock) => {
      held = !!lock;
      resolve(held);
      return held ? new Promise<void>(() => {}) : undefined; // keep it until the tab closes
    }).catch(() => { if (held) onLost(); else resolve(true); });
  });
}

const TEXT = {
  tr: { text: 'PassVault başka bir sekmede açık. Kayıtların karışmaması için tek sekmede çalışır.', use: 'Burada kullan' },
  en: { text: 'PassVault is open in another tab. It runs in one tab at a time so saved items are not overwritten.', use: 'Use it here' },
};

/** Resolves once this tab may run; until then the page shows where the app is open. */
export async function waitForTab(host: HTMLElement, locale: 'tr' | 'en'): Promise<void> {
  const locks = (navigator as { locks?: Locks }).locks;
  const lost = () => location.reload(); // locks the vault here and shows the notice
  if (await claimTab(locks, false, lost)) return;
  await Promise.all([import('@/lib/theme.css'), import('@/popup/styles.css')]); // the app that brings them is not loaded yet
  await new Promise<void>((resolve) => {
    const box = document.createElement('main');
    box.className = 'screen center';
    const p = document.createElement('p');
    p.textContent = TEXT[locale].text;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-primary';
    btn.textContent = TEXT[locale].use;
    btn.onclick = () => { box.remove(); resolve(); };
    box.append(p, btn);
    host.append(box);
    btn.focus();
  });
  await claimTab(locks, true, lost);
}

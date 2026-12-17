// iPhone / browser web app: the desktop app without Tauri (vault in localStorage), plus phone layout.
import './web.css';
import '../desktop/main';
import { INSTALL_HINT_KEY, installHintText, shouldShowInstallHint, updateText } from '../src/lib/installHint';

/** One-line bar at the top of the page (install hint, update prompt). */
function noteBar(id: string, text: string, button: string, onClick: () => void): void {
  if (document.getElementById(id)) return;
  const bar = document.createElement('div');
  bar.id = id;
  bar.className = 'pv-note';
  bar.setAttribute('role', 'note');
  const span = document.createElement('span');
  span.textContent = text;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-sm';
  btn.textContent = button;
  btn.onclick = onClick;
  bar.append(span, btn);
  document.body.appendChild(bar);
}

// offline start (web/sw.ts); a failure only means no offline copy
if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).then((reg) => {
    // a newer build installed while this page runs on the old one: offer to switch (reload re-locks the vault)
    const offer = (w: ServiceWorker | null) => {
      if (!w || !navigator.serviceWorker.controller) return; // first install: nothing to replace
      const t = updateText(navigator.language);
      // literal on purpose: importing src/lib/swRules here would split it into a chunk the worker cannot load
      noteBar('pv-update', t.text, t.reload, () => w.postMessage({ type: 'pv:skip-waiting' })); // = SKIP_WAITING
    };
    offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed') offer(w); });
    });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void reg.update().catch(() => {}); });
  }).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
}

// iOS has no install prompt: say once how to put the app on the home screen
const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
if (shouldShowInstallHint(navigator.userAgent, standalone, navigator.maxTouchPoints, localStorage.getItem(INSTALL_HINT_KEY) === '1')) {
  const t = installHintText(navigator.language);
  noteBar('pv-install', t.text, t.close, () => { localStorage.setItem(INSTALL_HINT_KEY, '1'); document.getElementById('pv-install')?.remove(); });
}

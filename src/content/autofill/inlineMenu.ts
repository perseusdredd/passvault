/**
 * Framework-free inline suggestion menu rendered in a Shadow DOM host so page
 * CSS cannot restyle it (and our CSS cannot leak). Closed shadow root.
 */

export interface MenuItem {
  id: string;
  title: string;
  subtitle?: string;
}

interface MenuState {
  host: HTMLElement;
  list: HTMLElement;
  items: MenuItem[];
  index: number;
  onPick: (item: MenuItem) => void;
  cleanup: () => void;
}

let state: MenuState | null = null;

const CSS = `
:host{all:initial}
.menu{position:fixed;z-index:2147483647;max-width:320px;background:#fff;color:#111;
 font:13px system-ui,sans-serif;border:1px solid #d0d0d5;border-radius:8px;
 box-shadow:0 6px 24px rgba(0,0,0,.2);padding:4px;box-sizing:border-box}
.row{padding:6px 8px;border-radius:6px;cursor:pointer;display:flex;flex-direction:column}
.row[aria-selected=true]{background:#e8f0fe}
.t{font-weight:600}.s{color:#666;font-size:12px}
@media (prefers-color-scheme:dark){.menu{background:#1f1f24;color:#eee;border-color:#3a3a42}
 .row[aria-selected=true]{background:#2b3a55}.s{color:#aaa}}`;

/**
 * Host element lives in the page DOM, so page CSS applies to it. Reset with
 * `all: initial !important` and re-assert what the menu needs, as inline
 * !important declarations (beat any non-inline page rule).
 */
// Values in the form style.getPropertyValue() reads back ('0' would read '0px'): hostTampered
// compares them, and a mismatch closed the menu on its first DOM mutation.
const HOST_STYLE: Array<[string, string]> = [
  ['all', 'initial'],
  ['display', 'block'],
  ['position', 'fixed'],
  ['top', '0px'],
  ['left', '0px'],
  ['width', '0px'],
  ['height', '0px'],
  ['overflow', 'visible'],
  ['z-index', '2147483647'],
  ['opacity', '1'],
  ['visibility', 'visible'],
  ['pointer-events', 'auto'],
  ['transform', 'none'],
  ['filter', 'none'],
  ['clip-path', 'none'],
  ['mix-blend-mode', 'normal'],
];

function applyHostStyle(host: HTMLElement): void {
  for (const [k, v] of HOST_STYLE) host.style.setProperty(k, v, 'important');
}

function hostTampered(host: HTMLElement): boolean {
  if (!host.isConnected) return true;
  for (const [k, v] of HOST_STYLE) {
    if (k === 'all') continue;
    if (host.style.getPropertyValue(k) !== v || host.style.getPropertyPriority(k) !== 'important') return true;
  }
  const cs = getComputedStyle(host);
  return cs.opacity !== '1' || cs.visibility !== 'visible' || cs.display === 'none' ||
    cs.transform !== 'none' || cs.pointerEvents === 'none';
}

function createHost(): { host: HTMLElement; root: ShadowRoot } {
  const host = document.createElement('passvault-menu');
  applyHostStyle(host);
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = CSS;
  root.appendChild(style);
  return { host, root };
}

function createRow(item: MenuItem, selected: boolean): HTMLElement {
  const row = document.createElement('div');
  row.className = 'row';
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', String(selected));
  const t = document.createElement('span');
  t.className = 't';
  t.textContent = item.title; // textContent only: never innerHTML with vault data
  row.appendChild(t);
  if (item.subtitle) {
    const s = document.createElement('span');
    s.className = 's';
    s.textContent = item.subtitle;
    row.appendChild(s);
  }
  return row;
}

function position(menu: HTMLElement, anchor: HTMLElement): void {
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(0, r.left)}px`;
  menu.style.top = `${r.bottom + 2}px`;
  menu.style.minWidth = `${Math.max(220, r.width)}px`;
}

function render(s: MenuState): void {
  const rows = s.items.map((it, i) => createRow(it, i === s.index));
  rows.forEach((row, i) => {
    // mousedown fires before the input blurs, so the menu is still alive
    row.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (!e.isTrusted) return; // ignore synthetic clicks from the page (L4)
      pick(i);
    });
    row.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation(); // never act on click; only a trusted mousedown picks
    });
  });
  s.list.replaceChildren(...rows);
}

function pick(i: number): void {
  const s = state;
  const item = s?.items[i];
  if (!s || !item) return;
  const cb = s.onPick;
  hideInlineMenu();
  cb(item);
}

function onKey(e: KeyboardEvent): void {
  const s = state;
  if (!s || !e.isTrusted) return; // ignore synthetic events from the page
  const n = s.items.length;
  if (e.key === 'ArrowDown') s.index = (s.index + 1) % n;
  else if (e.key === 'ArrowUp') s.index = (s.index - 1 + n) % n;
  else if (e.key === 'Enter') {
    e.preventDefault();
    e.stopPropagation();
    pick(s.index);
    return;
  } else if (e.key === 'Escape') {
    hideInlineMenu();
    return;
  } else return;
  e.preventDefault();
  render(s);
}

export function showInlineMenu(
  anchorEl: HTMLElement,
  items: MenuItem[],
  onPick: (item: MenuItem) => void,
): void {
  hideInlineMenu();
  if (!items.length) return;
  const { host, root } = createHost();
  const list = document.createElement('div');
  list.className = 'menu';
  list.setAttribute('role', 'listbox');
  root.appendChild(list);
  position(list, anchorEl);

  const reposition = () => position(list, anchorEl);
  const onDocDown = (e: MouseEvent) => {
    if (!e.composedPath().includes(host)) hideInlineMenu();
  };
  // Tampering with the host (style/attrs, removal) closes the menu rather than
  // leaving a possibly hidden/retargeted clickjacking surface.
  const mo = new MutationObserver(() => {
    if (hostTampered(host)) hideInlineMenu();
  });
  mo.observe(host, { attributes: true });
  mo.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('mousedown', onDocDown, true);
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);

  state = {
    host, list, items, index: 0, onPick,
    cleanup: () => {
      mo.disconnect();
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDocDown, true);
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
    },
  };
  render(state);
  (document.body ?? document.documentElement).appendChild(host);
}

export function hideInlineMenu(): void {
  if (!state) return;
  state.cleanup();
  state.host.remove();
  state = null;
}

export function isMenuOpen(): boolean {
  return state !== null;
}

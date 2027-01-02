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
  rows: HTMLElement[];
  /** -1: nothing chosen, Enter belongs to the page */
  index: number;
  /** rows fully on screen, since when */
  seen: Map<Element, number>;
  /** when the menu opened or last moved, and where it was then */
  placedAt: number;
  place: string;
  /** when the mouse came over the menu (a finger has no such moment) */
  enteredAt: number | undefined;
  strict: boolean;
  /** smallest devicePixelRatio at which a pick counts */
  minScale: number;
  onPick: (item: MenuItem) => void;
  cleanup: () => void;
}

/** A pick counts only on a row that has been on screen this long: not for a menu put under a click already on its way. */
const MIN_SEEN_MS = 300;

let state: MenuState | null = null;

const CSS = `
:host{all:initial}
.menu{position:fixed;z-index:2147483647;max-width:320px;background:#fff;color:#111;
 font:13px system-ui,sans-serif;border:1px solid #d0d0d5;border-radius:8px;
 box-shadow:0 6px 24px rgba(0,0,0,.2);padding:4px;box-sizing:border-box;max-height:min(320px,50vh);overflow-y:auto}
.row{padding:6px 8px;border-radius:6px;cursor:pointer;display:flex;flex-direction:column}
.row[aria-selected=true],.row:hover{background:#e8f0fe}
.t{font-weight:600}.s,.note{color:#666;font-size:12px}.note{padding:6px 8px}
@media (prefers-color-scheme:dark){.menu{background:#1f1f24;color:#eee;border-color:#3a3a42}
 .row[aria-selected=true],.row:hover{background:#2b3a55}.s,.note{color:#aaa}}`;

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

/** The open dialog around `el`, also when shadow roots or slots lie between: a modal one makes everything outside it unusable. */
function dialogAround(el: HTMLElement): Element | null {
  for (let n: Node | null = el; n; n = (n as Element).assignedSlot ?? n.parentNode ?? (n as ShadowRoot).host ?? null) {
    if (n instanceof HTMLDialogElement && n.open) return n;
  }
  return null;
}

function createRow(item: MenuItem): HTMLElement {
  const row = document.createElement('div');
  row.className = 'row';
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', 'false');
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
  menu.style.minWidth = `${Math.min(320, Math.max(220, r.width))}px`;
  menu.style.maxHeight = '';
  menu.style.left = `${Math.max(0, Math.min(r.left, innerWidth - menu.offsetWidth))}px`;
  // below the field; above it when it only fits there, or fits nowhere and that side has more room
  const [under, over] = [innerHeight - r.bottom - 4, r.top - 4];
  const above = menu.offsetHeight > under && over > under;
  menu.style.maxHeight = `${Math.max(60, Math.min(320, innerHeight / 2, above ? over : under))}px`; // every row can be scrolled into view
  const h = menu.offsetHeight;
  menu.style.top = `${above ? r.top - 2 - h : r.bottom + 2}px`;
}

function select(s: MenuState, index: number): void {
  s.index = index;
  s.rows.forEach((row, i) => row.setAttribute('aria-selected', String(i === index)));
  s.rows[index]?.scrollIntoView({ block: 'nearest' });
}

function createRows(items: MenuItem[]): HTMLElement[] {
  const rows = items.map(createRow);
  rows.forEach((row, i) => {
    // mousedown fires before the input blurs, so the menu is still alive
    row.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (!e.isTrusted) return; // ignore synthetic clicks from the page (L4)
      pick(i, true);
    });
    row.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation(); // never act on click; only a trusted mousedown picks
    });
  });
  return rows;
}

const placeOf = (list: HTMLElement): string => { const r = list.getBoundingClientRect(); return `${r.left},${r.top}`; };

function pick(i: number, byPointer = false): void {
  const s = state;
  const item = s?.items[i];
  if (!s || !item) return;
  const now = performance.now();
  const since = s.seen.get(s.rows[i]!);
  // a page can shrink everything on it (CSS zoom) until the menu is a speck under its own button
  if (s.list.getBoundingClientRect().width < 120 || // 220 px unzoomed; sites with zoom .8 are fine
     devicePixelRatio < s.minScale) return explain(s);
  // strict: the page may also move a frame around this whole document, which only the mouse notices
  const entered = s.strict && byPointer ? (s.enteredAt ??= now) : 0;
  if (since === undefined || placeOf(s.list) !== s.place || now - Math.max(since, s.placedAt, entered) < MIN_SEEN_MS) {
    select(s, i); // shows that the click arrived; the next one counts
    if (since === undefined && now - s.placedAt > 1000) explain(s);
    return;
  }
  const cb = s.onPick;
  hideInlineMenu();
  cb(item);
}

/** A page effect (or something lying on top) keeps the browser from confirming that the menu is visible. */
function explain(s: MenuState): void {
  if (s.list.querySelector('.note')) return;
  const note = document.createElement('div');
  note.className = 'note';
  note.textContent = navigator.language.toLowerCase().startsWith('tr')
    ? 'Sayfa bu listenin üstünü örtüyor olabilir, bu yüzden doldurulmadı. Değeri PassVault penceresinden kopyala.'
    : 'The page may be covering this list, so nothing was filled. Copy the value from the PassVault window.';
  s.list.append(note);
}

function onKey(e: KeyboardEvent): void {
  const s = state;
  if (!s || !e.isTrusted) return; // ignore synthetic events from the page
  const n = s.items.length;
  if (e.key === 'ArrowDown') select(s, (s.index + 1) % n);
  else if (e.key === 'ArrowUp') select(s, s.index <= 0 ? n - 1 : s.index - 1);
  else if (e.key === 'Enter') {
    if (s.index < 0) { hideInlineMenu(); return; } // the user has not touched the menu: let the page submit
    e.preventDefault();
    e.stopPropagation();
    pick(s.index);
    return;
  } else if (e.key === 'Escape') {
    hideInlineMenu();
    return;
  } else return;
  e.preventDefault();
}

/** `strict`: also refuse a pick while anything of the page lies over the menu (Chromium reports that). */
export function showInlineMenu(
  anchorEl: HTMLElement,
  items: MenuItem[],
  onPick: (item: MenuItem) => void,
  strict = false,
  minScale = 0,
): void {
  hideInlineMenu();
  if (!items.length) return;
  const { host, root } = createHost();
  const list = document.createElement('div');
  list.className = 'menu';
  list.setAttribute('role', 'listbox');
  root.appendChild(list);
  const rows = createRows(items);
  list.append(...rows);

  const reposition = () => {
    const before = list.style.top + list.style.left;
    position(list, anchorEl);
    if (state && list.style.top + list.style.left !== before) state.placedAt = performance.now();
  };
  // the page can move the menu without a scroll or resize (a transform): that restarts the wait too
  let frame = 0;
  const watch = () => {
    const place = placeOf(list);
    if (state && place !== state.place) Object.assign(state, { place, placedAt: performance.now() });
    frame = requestAnimationFrame(watch);
  };
  list.addEventListener('pointerenter', (e) => { if (state && e.isTrusted) state.enteredAt = e.pointerType === 'mouse' ? performance.now() : 0; });
  const seen = new Map<Element, number>();
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const visible = e.intersectionRatio >= 0.95 && (!strict || (e as { isVisible?: boolean }).isVisible !== false);
      if (!visible) seen.delete(e.target);
      else if (!seen.has(e.target)) seen.set(e.target, performance.now());
    }
  }, { threshold: [0, 0.95], ...(strict ? { trackVisibility: true, delay: 100 } : {}) } as IntersectionObserverInit);
  // typing your own text or moving on closes the menu
  const onInput = (e: Event) => { if (e.isTrusted) hideInlineMenu(); };
  const onFocusIn = (e: FocusEvent) => { if (e.composedPath()[0] !== anchorEl) hideInlineMenu(); };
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
  document.addEventListener('focusin', onFocusIn, true);
  anchorEl.addEventListener('input', onInput);
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);

  state = {
    host, list, items, rows, index: -1, seen, placedAt: performance.now(), place: '', enteredAt: undefined, strict, minScale, onPick,
    cleanup: () => {
      cancelAnimationFrame(frame);
      mo.disconnect();
      io.disconnect();
      document.removeEventListener('focusin', onFocusIn, true);
      anchorEl.removeEventListener('input', onInput);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDocDown, true);
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
    },
  };
  // a pop-up that closes on an outside click must not see clicks on the menu
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'touchstart', 'touchend']) host.addEventListener(type, (e) => e.stopPropagation());
  (dialogAround(anchorEl) ?? document.body ?? document.documentElement).appendChild(host);
  // the top layer: an opacity, filter or transform on the page's body does not reach it
  if (typeof host.showPopover === 'function') { host.popover = 'manual'; host.showPopover(); }
  position(list, anchorEl); // needs the size, so only once it is in the page
  watch();
  rows.forEach((row) => io.observe(row));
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

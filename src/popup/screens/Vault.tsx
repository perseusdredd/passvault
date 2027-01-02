import { SYNCED_CHANNEL } from '@/lib/rpc';
import { currentRuntime } from '@/lib/runtime';
import { Archive, FileText, Fingerprint, Settings, Inbox, Keyboard, KeyRound, KeySquare, Lock, Plus, RefreshCw, ShieldCheck, Star, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ItemMeta, ItemType } from '@core/models/item';
import { call, copyText } from '../api';
import { Button, SearchBar } from '../components';
import { useI18n } from '../i18n';
import { allTags, EDITABLE_TYPES, filterItems, groupItems, httpOrigin, inboxBadge, isLockedError, FAILED_UNLOCKS_KEY, markUsed, parseSearch, parseUsed, visibleTags, pushHistory, sortItems, SORT_OPTIONS, syncIndicator, watchtowerBadge } from '../logic';
import type { SortBy } from '../logic';
import { escTarget, focusKind, moveSelection, primaryCopyField, shortcutFor, usernameFieldId } from '../shortcuts';
import { ItemList } from './ItemList';
import { ItemDetail } from './ItemDetail';
import { draft } from '../draft';
import type { OnlineResult } from './Watchtower';
import { lazyNamed } from '../lazy';

// Screens off the first-render path load on demand (task 22: smaller popup open cost).
const ItemEditor = lazyNamed(() => import('./ItemEditor'), 'ItemEditor');
const ItemHistory = lazyNamed(() => import('./ItemHistory'), 'ItemHistory');
const InboxScreen = lazyNamed(() => import('./Inbox'), 'Inbox');
const QuickUnlockSettings = lazyNamed(() => import('./QuickUnlock'), 'QuickUnlockSettings');
const Watchtower = lazyNamed(() => import('./Watchtower'), 'Watchtower');
const EmergencyKit = lazyNamed(() => import('./EmergencyKit'), 'EmergencyKit');
const Generator = lazyNamed(() => import('./Generator'), 'Generator');
const Passkeys = lazyNamed(() => import('./Passkeys'), 'Passkeys');
const Trash = lazyNamed(() => import('./Trash'), 'Trash');
const Relogin = lazyNamed(() => import('./Relogin'), 'Relogin');

// shortcut: last-used times live in this device's localStorage (not synced, autofill not counted); move into item meta if sync needs it.
const USED_KEY = 'pv:used';
const SORT_KEY = 'pv:sort';
const readSort = (): SortBy => { const v = localStorage.getItem(SORT_KEY); return SORT_OPTIONS.includes(v as SortBy) ? v as SortBy : 'title'; };

type View =
  | { name: 'list' }
  | { name: 'detail'; id: string }
  | { name: 'history'; id: string }
  | { name: 'inbox' }
  | { name: 'quickunlock' }
  | { name: 'watchtower' }
  | { name: 'kit' }
  | { name: 'generator' }
  | { name: 'passkeys' }
  | { name: 'trash' }
  | { name: 'relogin' }
  | { name: 'edit'; id: string | null; type: ItemType; password?: string };

export function VaultScreen({ onLocked }: { onLocked: () => void }) {
  const { tr, typeName, ago } = useI18n();
  const [view, setView] = useState<View>(() => { const d = draft.kept; return d ? { name: 'edit', id: d.id, type: d.type } : { name: 'list' }; });
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<ItemType | 'all'>('all');
  const [items, setItems] = useState<ItemMeta[]>([]);
  const [favOnly, setFavOnly] = useState(false);
  const [archOnly, setArchOnly] = useState(false);
  // the last archived item was restored: leave the (now empty) archive view
  useEffect(() => { if (archOnly && !items.some((i) => i.archived)) setArchOnly(false); }, [archOnly, items]);
  const [tag, setTag] = useState<string | null>(null);
  const [sort, setSort] = useState<SortBy>(readSort);
  const [used, setUsed] = useState<Record<string, number>>(() => parseUsed(localStorage.getItem(USED_KEY)));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [inboxCount, setInboxCount] = useState(0);
  const [wtCount, setWtCount] = useState(0);
  const [genHistory, setGenHistory] = useState<string[]>([]); // memory only, dropped on lock
  const seq = useRef(0);
  const lastOnline = useRef<OnlineResult | null>(null);
  const [sel, setSel] = useState(-1); // keyboard selection in display order
  const [help, setHelp] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // wrong master passwords before this unlock: stays until dismissed (the notice line clears itself after 2 s)
  const [failedNote, setFailedNote] = useState<number>(() => Math.max(0, Number(sessionStorage.getItem(FAILED_UNLOCKS_KEY)) || 0));
  useEffect(() => { sessionStorage.removeItem(FAILED_UNLOCKS_KEY); }, []); // shown once (initializer stays pure for StrictMode)
  const [syncInfo, setSyncInfo] = useState<{ status: Parameters<typeof syncIndicator>[0]; email: string | null }>({ status: null, email: null });
  const [syncing, setSyncing] = useState(false);
  const [siteIds, setSiteIds] = useState<ReadonlySet<string>>(() => new Set());
  const titleOf = useCallback((id: string) => items.find((i) => i.id === id)?.title ?? id, [items]);

  const [shownQuery, setShownQuery] = useState(''); // text of the search the list currently shows
  const [hits, setHits] = useState<ReadonlySet<string> | null>(null); // what that search found; `items` stays the whole vault
  const load = useCallback(async (q: string) => {
    const mine = ++seq.current;
    setLoading(true);
    const [r, found] = await Promise.all([call('items.list', {}), q.trim() ? call('items.list', { query: q.trim() }) : null]);
    if (mine !== seq.current) return; // a newer request superseded this one
    setLoading(false);
    if (!r.ok) {
      setError(r.error);
      if (isLockedError(r.error)) onLocked();
      return;
    }
    setError(null);
    setItems(r.data.items);
    setHits(found?.ok ? new Set(found.data.items.map((i) => i.id)) : null);
    setShownQuery(q);
  }, [onLocked]);

  // Pending incoming shares count (best effort; silent on failure).
  useEffect(() => {
    let alive = true;
    void (async () => {
      const r = await call('shares.inbox', {});
      if (alive && r.ok && Array.isArray(r.data.shares)) setInboxCount(r.data.shares.length);
    })();
    return () => { alive = false; };
  }, []);

  // Pull the account's latest vault on open, so edits from other devices show up right away.
  const reload = useRef(() => {});
  const search = useMemo(() => parseSearch(query), [query]);
  const { type: sType, tag: sTag, fav: sFav, archived: sArch, otp: sOtp } = search;
  reload.current = () => void load(search.text);
  const readSync = useCallback(async () => {
    const [st, acc] = await Promise.all([call('sync.status', {}), call('account.info', {})]);
    setSyncInfo({ status: st.ok ? st.data : null, email: acc.ok ? acc.data.email : null });
    return st.ok ? st.data : null;
  }, []);
  const syncNow = useCallback(async () => {
    setSyncing(true);
    const r = await call('sync.now', {});
    setSyncing(false);
    if (r.ok && r.data.ok) reload.current();
    await readSync();
  }, [readSync]);
  useEffect(() => {
    void (async () => {
      const st = await readSync();
      if (st?.configured && st.enabled) await syncNow();
    })();
  }, [readSync, syncNow]);
  // the window is open while a background sync brings another device's changes
  useEffect(() => {
    const ch = new BroadcastChannel(SYNCED_CHANNEL);
    ch.onmessage = () => { reload.current(); void readSync(); };
    return () => ch.close();
  }, [readSync]);
  // items can only be sent to an account that has published its key
  useEffect(() => {
    if (syncInfo.status?.lastSyncAt !== undefined) void call('account.ensureKeypair', { ifChanged: true });
  }, [syncInfo.status?.lastSyncAt]);
  const startRelogin = async () => {
    await call('account.signOutSync', {}); // the dropped login is useless; the local vault stays
    setView({ name: 'relogin' });
  };
  const sync = syncIndicator(syncInfo.status, syncInfo.email);

  // Debounced search.
  useEffect(() => {
    const t = window.setTimeout(() => { void load(search.text); }, search.text ? 150 : 0);
    return () => window.clearTimeout(t);
  }, [search.text, load]);

  const lock = useCallback(async () => {
    await call('vault.lock', {});
    onLocked();
  }, [onLocked]);

  const refresh = useCallback(() => { void load(search.text); }, [load, search.text]);

  const tags = useMemo(() => allTags(items), [items]);
  const tagOn = tag && tags.includes(tag) ? tag : null; // a tag that vanished stops filtering
  const [tagsOpen, setTagsOpen] = useState(false);
  const tagChips = useMemo(() => visibleTags(items, tagOn, tagsOpen), [items, tagOn, tagsOpen]);
  const touch = useCallback((id: string) => {
    setUsed((u) => { const next = markUsed(u, id, Date.now()); localStorage.setItem(USED_KEY, JSON.stringify(next)); return next; });
  }, []);
  // where "Geri" on an item leads: the screen it was opened from (kept through history/edit)
  const [detailFrom, setDetailFrom] = useState<'list' | 'watchtower'>('list');
  // last use before this open (opening counts as a use), for the detail's "Son kullanım"
  const [prevUsed, setPrevUsed] = useState<number | undefined>(undefined);
  const openItem = useCallback((id: string) => { setPrevUsed(parseUsed(localStorage.getItem(USED_KEY))[id]); touch(id); setDetailFrom('list'); setView({ name: 'detail', id }); }, [touch]);
  const openFromWatchtower = useCallback((id: string) => { setPrevUsed(parseUsed(localStorage.getItem(USED_KEY))[id]); touch(id); setDetailFrom('watchtower'); setView({ name: 'detail', id }); }, [touch]);
  const pickSort = (v: SortBy) => { setSort(v); localStorage.setItem(SORT_KEY, v); };

  // Display order of the list, what the arrows walk: A-Z keeps favorites first; other sorts are flat.
  const order = useMemo(() => {
    const shown = filterItems(hits ? items.filter((i) => hits.has(i.id)) : items, {
      type: sType ?? typeFilter, favoritesOnly: favOnly || !!sFav, tag: sTag ?? tagOn, archivedOnly: archOnly || !!sArch, otpOnly: !!sOtp,
    });
    return sort === 'title' ? groupItems(shown, 'alpha', siteIds).flatMap((g) => g.items) : sortItems(shown, sort, used);
  // only the filter tokens, not the search text: the text reaches the list through `hits` after the debounced load
  }, [items, hits, typeFilter, favOnly, tagOn, archOnly, sType, sTag, sFav, sArch, sOtp, sort, used, siteIds]);
  const searchFiltered = !!(sType || sTag || sFav || sArch || sOtp);

  // Extension popup: the logins of the tab it was opened on go first. Desktop/web have no tabs.
  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
    let alive = true;
    void chrome.tabs.query({ active: true, lastFocusedWindow: true }).then(async ([tab]) => {
      if (!tab?.url || !httpOrigin(tab.url)) return;
      const r = await call('items.forOrigin', { origin: tab.url });
      if (alive && r.ok) setSiteIds(new Set(r.data.items.filter((i) => i.type === 'login').map((i) => i.id)));
    }).catch(() => {});
    return () => { alive = false; };
  }, []);
  // reset the selection only when the visible order changes (copying marks an item used, which rebuilds the array)
  const orderKey = order.map((i) => i.id).join('\n');
  useEffect(() => { setSel(-1); }, [orderKey]);
  // With a query and no explicit selection, Enter acts on the top hit.
  // The list follows the text with a delay: until then it shows something else, and Enter waits for the right one.
  const stale = shownQuery !== search.text;
  const active = sel >= 0 && sel < order.length ? sel : query.trim() && order.length && !stale ? 0 : -1;
  const selected = active >= 0 ? order[active] ?? null : null;

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 3000);
    return () => window.clearTimeout(t);
  }, [notice]);

  // the clipboard clear time from Settings, appended to copy notices ('· 45 sn sonra panodan silinecek')
  const clearSecs = useRef(0);
  useEffect(() => { void call('settings.get', {}).then((r) => { if (r.ok) clearSecs.current = r.data.settings.clipboardClearSeconds; }); }, []);
  const clearsHint = useCallback((msg: string) => (clearSecs.current > 0 ? `${msg} · ${tr('keys.clearsIn', { n: clearSecs.current })}` : msg), [tr]);

  const copyPassword = useCallback(async (it: ItemMeta) => {
    const title = it.title || tr('common.untitled');
    const r = await call('items.get', { id: it.id });
    if (!r.ok) { setError(r.error); if (isLockedError(r.error)) onLocked(); return; }
    const target = r.data.item ? primaryCopyField(r.data.item) : null;
    if (!target) { setNotice(tr('keys.noPassword', { title })); return; }
    touch(it.id);
    const v = await call('secret.reveal', { id: it.id, fieldId: target.id });
    if (!v.ok) { setError(v.error); if (isLockedError(v.error)) onLocked(); return; }
    setNotice(v.data.value && await copyText(v.data.value) ? clearsHint(tr('keys.copied', { title, what: tr(`keys.what.${target.what}`) })) : tr('common.copyFailed'));
  }, [onLocked, tr, touch]);

  const copyUser = useCallback(async (it: ItemMeta) => {
    const title = it.title || tr('common.untitled');
    const r = await call('items.get', { id: it.id });
    if (!r.ok) { setError(r.error); if (isLockedError(r.error)) onLocked(); return; }
    const fieldId = r.data.item ? usernameFieldId(r.data.item) : null;
    if (!fieldId) { setNotice(tr('keys.noUser', { title })); return; }
    touch(it.id);
    const v = await call('secret.reveal', { id: it.id, fieldId });
    if (!v.ok) { setError(v.error); if (isLockedError(v.error)) onLocked(); return; }
    setNotice(v.data.value && await copyText(v.data.value) ? clearsHint(tr('keys.copied', { title, what: tr('keys.what.username') })) : tr('common.copyFailed'));
  }, [onLocked, tr, touch]);

  const copyTotp = useCallback(async (it: ItemMeta) => {
    const title = it.title || tr('common.untitled');
    let r = await call('totp.now', { id: it.id });
    if (r.ok && r.data.code !== null && r.data.hotp) { // counter-based: each copy must be a code not handed out before
      const n = await call('totp.next', { id: it.id });
      r = n.ok && n.data.code !== null ? { ok: true, data: { code: n.data.code, secondsLeft: 0 } } : n.ok ? { ok: true, data: { code: null } } : n;
    }
    if (!r.ok) { setError(r.error); if (isLockedError(r.error)) onLocked(); return; }
    if (r.data.code === null) { setNotice(tr('keys.noTotp', { title })); return; }
    touch(it.id);
    setNotice(await copyText(r.data.code) ? clearsHint(tr('keys.totpCopied', { title })) : tr('common.copyFailed'));
  }, [onLocked, tr, touch]);

  const act = useCallback((action: string, it: ItemMeta) => {
    if (action === 'open') openItem(it.id);
    else if (action === 'copyTotp') void copyTotp(it);
    else if (action === 'copyUser') void copyUser(it);
    else void copyPassword(it);
  }, [openItem, copyTotp, copyUser, copyPassword]);
  const [queued, setQueued] = useState<string | null>(null);
  useEffect(() => { setQueued(null); setSel(-1); }, [query]); // a row chosen in the previous search is not meant any more
  useEffect(() => {
    if (!queued || stale) return;
    setQueued(null);
    if (selected) act(queued, selected);
  }, [queued, stale, selected, act]);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setMenu(false); } };
    const onDown = (e: PointerEvent) => { if (!(e.target as Element).closest('.menu-wrap')) setMenu(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('pointerdown', onDown); };
  }, [menu]);

  const onList = view.name === 'list' && !menu;
  useEffect(() => {
    if (!onList) return;
    const onKey = (e: KeyboardEvent) => {
      if (help) {
        if (e.key === 'Escape') { e.preventDefault(); setHelp(false); }
        return;
      }
      const action = shortcutFor(e, focusKind(document.activeElement));
      if (!action) return;
      e.preventDefault();
      if (action === 'search') {
        const box = document.querySelector<HTMLInputElement>('.search-input');
        box?.focus(); box?.select();
      } else if (action === 'up' || action === 'down') {
        setSel(moveSelection(active, order.length, action === 'down' ? 1 : -1));
      } else if (action === 'first' || action === 'last') {
        setSel(order.length === 0 ? -1 : action === 'first' ? 0 : order.length - 1);
      } else if (action === 'help') {
        setHelp(true);
      } else if (action === 'lock') {
        void lock();
      } else if (selected) {
        act(action, selected);
      } else if (stale) {
        setQueued(action);
        void load(search.text);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onList, help, active, order, selected, act, stale, load, search.text, lock]);
  // Esc steps back from the sub-screens (not from text fields, not when a screen already used the key)
  useEffect(() => {
    const target = escTarget(view.name);
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || focusKind(document.activeElement) === 'field') return;
      e.preventDefault();
      if (target === 'list') setView({ name: 'list' });
      else if (target === 'detail' && 'id' in view && view.id) setView({ name: 'detail', id: view.id });
      else if (target === 'from') { setView(detailFrom === 'watchtower' ? { name: 'watchtower' } : { name: 'list' }); setDetailFrom('list'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view, detailFrom]);
  const copyFromRow = useCallback((it: ItemMeta) => { void copyPassword(it); }, [copyPassword]);
  const newLogin = useCallback(() => setView({ name: 'edit', id: null, type: 'login' }), []);

  if (view.name === 'detail') {
    return (
      <ItemDetail
        id={view.id}
        {...(prevUsed !== undefined ? { lastUsed: prevUsed } : {})}
        onBack={() => { setView(detailFrom === 'watchtower' ? { name: 'watchtower' } : { name: 'list' }); setDetailFrom('list'); }}
        onEdit={(it) => setView({ name: 'edit', id: it.id, type: it.type })}
        onHistory={() => setView({ name: 'history', id: view.id })}
        onChanged={refresh}
        onLocked={onLocked}
      />
    );
  }
  if (view.name === 'inbox') {
    return <InboxScreen onBack={() => setView({ name: 'list' })} onCount={setInboxCount} onAccepted={refresh} onLocked={onLocked} />;
  }
  if (view.name === 'watchtower') {
    return <Watchtower onBack={() => setView({ name: 'list' })} onOpen={openFromWatchtower} onLocked={onLocked} onCount={setWtCount} titleOf={titleOf} onChanged={refresh} lastOnline={lastOnline} />;
  }
  if (view.name === 'relogin') {
    const back = () => { setView({ name: 'list' }); void readSync(); };
    return <Relogin onBack={back} onLocked={onLocked} onDone={() => { back(); refresh(); setNotice(tr('relogin.done')); }} />;
  }
  if (view.name === 'trash') {
    return <Trash onBack={() => setView({ name: 'list' })} onLocked={onLocked} onChanged={refresh} />;
  }
  if (view.name === 'passkeys') {
    return <Passkeys onBack={() => setView({ name: 'list' })} onLocked={onLocked} onChanged={refresh} />;
  }
  if (view.name === 'kit') {
    return <EmergencyKit onBack={() => setView({ name: 'list' })} onLocked={onLocked} />;
  }
  if (view.name === 'generator') {
    return <Generator onBack={() => setView({ name: 'list' })} history={genHistory} onCopied={(v) => setGenHistory((h) => pushHistory(h, v))}
      onUse={(v) => { setGenHistory((h) => pushHistory(h, v)); setView({ name: 'edit', id: null, type: 'login', password: v }); }} />;
  }
  if (view.name === 'quickunlock') {
    return <QuickUnlockSettings onBack={() => setView({ name: 'list' })} />;
  }
  if (view.name === 'history') {
    return (
      <ItemHistory
        id={view.id}
        onBack={() => setView({ name: 'detail', id: view.id })}
        onRestored={refresh}
        onLocked={onLocked}
      />
    );
  }
  if (view.name === 'edit') {
    return (
      <ItemEditor
        id={view.id}
        initialType={view.type}
        {...(view.password ? { initialPassword: view.password } : {})}
        onCancel={() => setView(view.id ? { name: 'detail', id: view.id } : { name: 'list' })}
        onSaved={(id) => { refresh(); setView({ name: 'detail', id }); }}
        onLocked={onLocked}
      />
    );
  }

  return (
    <main className="screen">
      <h1 className="sr-only">{tr('vault.heading')}</h1>
      <header className="bar">
        <SearchBar value={query} onChange={setQuery} autoFocus />
        <div className="menu-wrap">
          <Button variant="primary" size="sm" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}><Plus size={15} aria-hidden="true" />{tr('vault.new')}</Button>
          {menu ? (
            <ul className="menu" role="menu" onKeyDown={(e) => { if (e.key === 'Escape') setMenu(false); }}>
              {EDITABLE_TYPES.map((t) => (
                <li key={t} role="none">
                  <button type="button" role="menuitem" className="menu-item" onClick={() => { setMenu(false); setView({ name: 'edit', id: null, type: t }); }}>
                    {typeName(t)}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </header>

      <div className="chips" role="group" aria-label={tr('vault.filterByType')}>
        {(['all', ...EDITABLE_TYPES] as const).map((t) => (
          <button key={t} type="button" className="chip" aria-pressed={typeFilter === t} onClick={() => setTypeFilter(t)}>
            {t === 'all' ? tr('vault.all') : typeName(t)}
          </button>
        ))}
      </div>

      <div className="filters">
        <div className="chips" role="group" aria-label={tr('vault.filterByTag')}>
          <button type="button" className="chip" aria-pressed={favOnly} onClick={() => setFavOnly((f) => !f)}>
            <Star size={12} aria-hidden="true" />{tr('list.favorites')}
          </button>
          {archOnly || items.some((i) => i.archived) ? (
            <button type="button" className="chip" aria-pressed={archOnly} onClick={() => setArchOnly((a) => !a)}>
              <Archive size={12} aria-hidden="true" />{tr('list.archive')}
            </button>
          ) : null}
          {tagChips.shown.map((t) => (
            <button key={t} type="button" className="chip" aria-pressed={tagOn === t} onClick={() => setTag(tagOn === t ? null : t)}>#{t}</button>
          ))}
          {tagChips.hidden > 0 || tagsOpen ? (
            <button type="button" className="chip chip-more" aria-expanded={tagsOpen} onClick={() => setTagsOpen((o) => !o)}>
              {tagsOpen ? tr('list.tagsLess') : tr('list.tagsMore', { n: tagChips.hidden })}
            </button>
          ) : null}
        </div>
        <select className="input input-inline sort-select" aria-label={tr('vault.sort')} title={tr('vault.sort')} value={sort} onChange={(e) => pickSort(e.target.value as SortBy)}>
          {SORT_OPTIONS.map((o) => <option key={o} value={o}>{tr(`vault.sort.${o}`)}</option>)}
        </select>
      </div>

      {sync.kind === 'relogin' ? (
        <div className="banner banner-warn sync-banner" role="alert">
          <span>{tr(sync.signedOut ? 'sync.signedOutBanner' : 'sync.reloginBanner')}</span>
          <Button size="sm" onClick={() => { void startRelogin(); }}>{tr('sync.reloginBtn')}</Button>
        </div>
      ) : sync.kind === 'disabled' ? (
        <div className="sync-line sync-error"><span>{tr('sync.disabled')}</span></div>
      ) : sync.kind !== 'off' ? (
        <div className={sync.kind === 'error' && !syncing ? 'sync-line sync-error' : 'sync-line'}>
          <span>{syncing ? tr('sync.syncing') : sync.kind === 'error' ? tr('sync.failed') : sync.lastSyncAt ? tr('sync.ok', { ago: ago(sync.lastSyncAt, Date.now()) }) : tr('sync.never')}</span>
          <button type="button" className="icon-btn" onClick={() => { void syncNow(); }} disabled={syncing} aria-label={tr('sync.now')} title={tr('sync.now')}>
            <RefreshCw size={13} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {error ? <p className="banner banner-error" role="alert">{error}</p> : null}
      {failedNote > 0 ? (
        <div className="banner banner-error failed-note" role="alert">
          <span>{tr('unlock.failedSince', { n: failedNote })}</span>
          <Button size="sm" variant="ghost" onClick={() => setFailedNote(0)}>{tr('common.ok')}</Button>
        </div>
      ) : null}
      <p className={notice ? 'banner' : 'sr-only'} role="status">{notice ?? ''}</p>
      <div className="scroll">
        <ItemList items={order} loading={loading} query={shownQuery} groupBy={sort === 'title' ? 'alpha' : 'flat'} siteIds={siteIds} filtered={favOnly || archOnly || tagOn !== null || searchFiltered} selectedId={selected?.id ?? null} onOpen={openItem} onCopy={copyFromRow} onNew={newLogin} />
      </div>
      <nav className="dock" aria-label="PassVault">
        <button type="button" className="dock-btn" onClick={() => setView({ name: 'inbox' })} aria-label={inboxCount > 0 ? tr('inbox.openN', { n: inboxCount }) : tr('inbox.open')} title={tr('inbox.open')}>
          <Inbox size={18} aria-hidden="true" />
          {inboxCount > 0 ? <span className="dock-badge">{inboxBadge(inboxCount)}</span> : null}
        </button>
        <button type="button" className="dock-btn" onClick={() => setView({ name: 'watchtower' })} aria-label={wtCount > 0 ? tr('wt.openN', { n: wtCount }) : tr('wt.open')} title={tr('wt.open')}>
          <ShieldCheck size={18} aria-hidden="true" />
          {wtCount > 0 ? <span className="dock-badge">{watchtowerBadge(wtCount)}</span> : null}
        </button>
        <button type="button" className="dock-btn" onClick={() => setView({ name: 'generator' })} aria-label={tr('gen.open')} title={tr('gen.open')}>
          <KeyRound size={18} aria-hidden="true" />
        </button>
        <button type="button" className="dock-btn" onClick={() => setView({ name: 'passkeys' })} aria-label={tr('pk.open')} title={tr('pk.open')}>
          <KeySquare size={18} aria-hidden="true" />
        </button>
        <button type="button" className="dock-btn" onClick={() => setView({ name: 'trash' })} aria-label={tr('trash.open')} title={tr('trash.open')}>
          <Trash2 size={18} aria-hidden="true" />
        </button>
        <button type="button" className="dock-btn" onClick={() => setHelp(true)} aria-label={tr('keys.open')} title={tr('keys.open')}>
          <Keyboard size={18} aria-hidden="true" />
        </button>
        <button type="button" className="dock-btn" onClick={() => setView({ name: 'quickunlock' })} aria-label={tr('qu.enrollTitle')} title={tr('qu.enrollTitle')}>
          <Fingerprint size={18} aria-hidden="true" />
        </button>
        <button type="button" className="dock-btn" onClick={() => setView({ name: 'kit' })} aria-label={tr('kit.open')} title={tr('kit.open')}>
          <FileText size={18} aria-hidden="true" />
        </button>
        {currentRuntime() === 'extension' ? (
          // desktop and web have their own gear; the extension popup otherwise only reaches Settings via right-click > Options
          <button type="button" className="dock-btn" onClick={() => { void chrome.runtime.openOptionsPage(); }} aria-label={tr('vault.settings')} title={tr('vault.settings')}>
            <Settings size={18} aria-hidden="true" />
          </button>
        ) : null}
        <button type="button" className="dock-btn" onClick={() => { void lock(); }} aria-label={tr('vault.lock')} title={tr('vault.lock')}>
          <Lock size={18} aria-hidden="true" />
        </button>
      </nav>
      {help ? <ShortcutSheet onClose={() => setHelp(false)} /> : null}
    </main>
  );
}

function ShortcutSheet({ onClose }: { onClose: () => void }) {
  const { tr } = useI18n();
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => prev?.focus();
  }, []);
  const rows: Array<[string[][], string]> = [
    [[['/'], ['Ctrl', 'K']], tr('keys.search')],
    [[['↑', '↓']], tr('keys.move')],
    [[['Enter']], tr('keys.copy')],
    [[['Shift', 'Enter']], tr('keys.copyTotp')],
    [[['Alt', 'Enter']], tr('keys.copyUser')],
    [[['Ctrl', 'Enter']], tr('keys.openItem')],
    [[['Ctrl', 'L']], tr('keys.lock')],
    [[['Home'], ['End']], tr('keys.firstLast')],
    [[['Esc']], tr('keys.back')],
    [[['Ctrl', 'E']], tr('keys.edit')],
    [[['tag:iş'], ['type:kart'], ['is:fav'], ['has:2fa']], tr('keys.filters')],
    [[['?']], tr('keys.help')],
  ];
  // Portal: the popup root is its own stacking context; the desktop gear button sits outside it.
  return createPortal(
    <div className="sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="keys-title">
        <div className="sheet-head">
          <h2 id="keys-title">{tr('keys.title')}</h2>
          <button ref={closeRef} type="button" className="icon-btn" onClick={onClose} aria-label={tr('keys.close')} title={tr('keys.close')}><X size={16} aria-hidden="true" /></button>
        </div>
        <ul className="keys">
          {rows.map(([combos, label]) => (
            <li key={label}>
              <span>{label}</span>
              <span className="combo">
                {combos.map((c, i) => (
                  <span key={c.join('+')} className="combo">
                    {i > 0 ? <span>{tr('keys.or')}</span> : null}
                    {c.map((k) => <kbd key={k}>{k}</kbd>)}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>,
    document.body,
  );
}

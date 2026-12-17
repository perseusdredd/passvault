import { memo, useEffect, useRef } from 'react';
import type { ItemMeta } from '@core/models/item';
import { useI18n } from '../i18n';
import { Copy, Plus, Upload } from 'lucide-react';
import { openSettings } from '@/lib/openSettings';
import { Button, TypeIcon } from '../components';
import { avatarHue, groupItems, initialOf } from '../logic';
import type { GroupBy } from '../logic';

export interface ItemListProps {
  /** Empty vault: start a new login (shown with an import shortcut). */
  onNew?: () => void;
  /** Quick copy of a login's password from its row. */
  onCopy?: (item: ItemMeta) => void;
  items: ItemMeta[];
  loading: boolean;
  query: string;
  groupBy?: GroupBy;
  /** ids of the current tab's logins: shown first as "This site" */
  siteIds?: ReadonlySet<string>;
  /** A favorites/tag filter is on: an empty list means "no matches", not "empty vault". */
  filtered?: boolean;
  /** Keyboard-selected item, highlighted and kept in view. */
  selectedId?: string | null;
  onOpen: (id: string) => void;
}

export function Avatar({ item }: { item: Pick<ItemMeta, 'title' | 'type'> }) {
  const hue = avatarHue(item.title || item.type);
  return (
    <span className="avatar" style={{ ['--hue' as string]: String(hue) }} aria-hidden="true">
      {item.type === 'login' ? initialOf(item.title) : <TypeIcon type={item.type} size={16} />}
    </span>
  );
}

// memo: typing in the search box re-renders the vault screen; the rows only when their props change (2000 rows took ~0.9 s per keystroke)
export const ItemList = memo(function ItemList({ items, loading, query, groupBy = 'alpha', siteIds, filtered = false, selectedId = null, onOpen, onNew, onCopy }: ItemListProps) {
  const { tr, typeName } = useI18n();
  const selRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { selRef.current?.scrollIntoView({ block: 'nearest' }); }, [selectedId]);
  if (loading && items.length === 0) {
    return <p className="empty" role="status">{tr('common.loading')}</p>;
  }
  if (items.length === 0) {
    const blank = !query && !filtered;
    return (
      <div className="empty-wrap">
        <p className="empty" role="status">
          {query ? tr('list.noMatch', { query }) : filtered ? tr('list.noFiltered') : tr('list.empty')}
        </p>
        {blank && onNew ? (
          <div className="empty-actions">
            <Button variant="primary" size="sm" onClick={onNew}><Plus size={14} aria-hidden="true" />{tr('list.newLogin')}</Button>
            <Button size="sm" onClick={() => openSettings('import')}><Upload size={14} aria-hidden="true" />{tr('list.import')}</Button>
          </div>
        ) : null}
      </div>
    );
  }
  const groups = groupItems(items, groupBy, siteIds).map((g) => ({
    ...g,
    label: g.key === 'site' ? tr('list.thisSite') : g.key === 'fav' ? tr('list.favorites') : g.key === 'all' ? (g.label ? tr('list.allItems') : '') : groupBy === 'type' ? typeName(g.items[0]?.type ?? 'login') : g.label,
  }));
  return (
    <div className="list" aria-busy={loading || undefined}>
      {groups.map((g) => (
        <section key={g.key} aria-label={g.label || tr('list.items')}>
          {g.label ? <h2 className="group-title">{g.label}</h2> : null}
          <ul className="items">
            {g.items.map((it) => (
              <li key={it.id} className="item-li">
                <button type="button" className="item-btn" ref={it.id === selectedId ? selRef : undefined} aria-current={it.id === selectedId || undefined} onClick={() => onOpen(it.id)}>
                  <Avatar item={it} />
                  <span className="item-text">
                    <span className="item-title">{it.title || tr('common.untitled')}</span>
                    <span className="item-sub">{it.subtitle || typeName(it.type)}</span>
                  </span>
                  {it.otp ? <span className="otp-mark" title={tr('list.has2fa')} aria-label={tr('list.has2fa')}>2FA</span> : null}
                  {it.favorite ? <span className="fav" aria-label={tr('list.favorite')}>{'★'}</span> : null}
                </button>
                {onCopy && (it.type === 'login' || it.type === 'password') ? (
                  <button type="button" className="icon-btn row-copy" aria-label={tr('list.copyPw', { title: it.title || tr('common.untitled') })} title={tr('list.copyPwShort')} onClick={() => onCopy(it)}>
                    <Copy size={15} aria-hidden="true" />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
});

import { ArrowLeft, RotateCcw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { ItemMeta } from '@core/models/item';
import { call } from '../api';
import { Button } from '../components';
import { Avatar } from './ItemList';
import { useI18n } from '../i18n';
import { formatTimestamp, isLockedError } from '../logic';

const ALL = '*all*'; // confirming the whole trash, not one row

/** Soft-deleted items (passkeys included): restore, or erase for good after an inline confirm. */
export function Trash({ onBack, onLocked, onChanged }: {
  onBack: () => void;
  onLocked: () => void;
  onChanged: () => void;
}) {
  const { tr, locale, typeName } = useI18n();
  const [rows, setRows] = useState<ItemMeta[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fail = useCallback((e: string) => {
    if (isLockedError(e)) onLocked();
    else setError(e);
  }, [onLocked]);

  const load = useCallback(async () => {
    const r = await call('trash.list', {});
    if (!r.ok) return fail(r.error);
    setRows(r.data.items);
  }, [fail]);

  useEffect(() => { void load(); }, [load]);

  const act = async (method: 'trash.restore' | 'trash.purge', id: string) => {
    setBusy(true);
    setError(null);
    const r = await call(method, { id });
    setBusy(false);
    setConfirming(null);
    if (!r.ok) return fail(r.error);
    if (!r.data.ok) setError(tr('trash.failed'));
    else setNotice(tr(method === 'trash.restore' ? 'trash.restored' : 'trash.purged'));
    onChanged();
    await load();
  };

  const emptyAll = async () => {
    setBusy(true);
    setError(null);
    const r = await call('trash.empty', {});
    setBusy(false);
    setConfirming(null);
    if (!r.ok) return fail(r.error);
    setNotice(tr('trash.emptied', { n: r.data.purged }));
    onChanged();
    await load();
  };

  return (
    <div className="screen">
      <header className="bar">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />{tr('common.back')}</Button>
        <h1 className="screen-title">{tr('trash.title')}</h1>
      </header>
      <main className="scroll">
        {error ? <p className="banner banner-error" role="alert">{error}</p> : null}
        {notice ? <p className="banner" role="status">{notice}</p> : null}
        {rows === null && !error ? <p className="empty">{tr('common.loading')}</p> : null}
        {rows !== null && rows.length === 0 ? (
          <div className="empty"><Trash2 size={28} className="empty-icon" aria-hidden="true" /><p>{tr('trash.empty')}</p></div>
        ) : null}
        {rows?.length ? (
          confirming === ALL ? (
            <div className="card wt-dup-confirm" role="alertdialog" aria-label={tr('trash.emptyAll')}>
              <p className="row-label">{tr('trash.emptyConfirm', { n: rows.length })}</p>
              <div className="wt-dup-actions">
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(null)}>{tr('common.cancel')}</Button>
                <Button size="sm" variant="danger" disabled={busy} onClick={() => { void emptyAll(); }}>{tr('trash.emptyAll')}</Button>
              </div>
            </div>
          ) : (
            <div className="trash-empty">
              <Button variant="danger" size="sm" disabled={busy || confirming !== null} onClick={() => setConfirming(ALL)}>
                <Trash2 size={14} aria-hidden="true" />{tr('trash.emptyAll')}
              </Button>
            </div>
          )
        ) : null}
        {rows?.length ? (
          <ul className="card">
            {rows.map((m) => {
              const name = m.title || tr('common.untitled');
              return (
                <li key={m.id} className="pk-row">
                  <div className="row">
                    <Avatar item={m} />
                    <span className="row-main">
                      <span className="row-value pk-rp">{name}</span>
                      <span className="row-label pk-meta">{typeName(m.type)} · {tr('trash.deletedAt', { when: formatTimestamp(m.updatedAt, locale) })}</span>
                    </span>
                    {confirming === m.id ? null : (
                      <div className="row-actions">
                        <button type="button" className="icon-btn" disabled={busy} onClick={() => { void act('trash.restore', m.id); }}
                          aria-label={tr('trash.restoreN', { name })} title={tr('trash.restore')}>
                          <RotateCcw size={16} aria-hidden="true" />
                        </button>
                        <button type="button" className="icon-btn" disabled={busy} onClick={() => setConfirming(m.id)}
                          aria-label={tr('trash.purgeN', { name })} title={tr('trash.purge')}>
                          <Trash2 size={16} aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>
                  {confirming === m.id ? (
                    <div className="wt-dup-confirm" role="alertdialog" aria-label={tr('trash.purgeN', { name })}>
                      <p className="row-label">{tr('trash.purgeConfirm')}</p>
                      <div className="wt-dup-actions">
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(null)}>{tr('common.cancel')}</Button>
                        <Button size="sm" variant="danger" disabled={busy} onClick={() => { void act('trash.purge', m.id); }}>{tr('trash.purge')}</Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </main>
    </div>
  );
}

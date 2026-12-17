import { useCallback, useEffect, useState } from 'react';
import { call } from '../api';
import { Button } from '../components';
import { useI18n } from '../i18n';
import { formatTimestamp, isLockedError, sortHistory } from '../logic';
import type { HistoryEntry } from '../logic';

export interface ItemHistoryProps {
  id: string;
  onBack: () => void;
  onRestored: () => void;
  onLocked: () => void;
}

/** Lists stored versions of an item and restores one after confirmation. */
export function ItemHistory({ id, onBack, onRestored, onLocked }: ItemHistoryProps) {
  const { tr, locale, ago } = useI18n();
  const [rows, setRows] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  const fail = useCallback((msg: string) => {
    setError(msg);
    if (isLockedError(msg)) onLocked();
  }, [onLocked]);

  const load = useCallback(async () => {
    const r = await call('items.history', { id });
    if (!r.ok) return fail(r.error);
    setRows(sortHistory(r.data.versions));
  }, [id, fail]);

  useEffect(() => { void load(); }, [load]);

  const restore = async (index: number) => {
    setBusy(true);
    setError(null);
    const r = await call('items.restore', { id, index });
    setBusy(false);
    setConfirm(null);
    if (!r.ok) return fail(r.error);
    if (!r.data.ok) return setError(tr('hist.restoreFailed'));
    setNotice(tr('hist.restored'));
    onRestored();
    await load();
  };

  const clearAll = async () => {
    setBusy(true);
    setError(null);
    const r = await call('items.clearHistory', { id });
    setBusy(false);
    setConfirmClear(false);
    if (!r.ok) return fail(r.error);
    if (!r.data.ok) return setError(tr('hist.restoreFailed'));
    setNotice(tr('hist.cleared'));
    await load();
  };

  const now = Date.now();
  return (
    <div className="screen">
      <header className="bar">
        <Button variant="ghost" size="sm" onClick={onBack} aria-label={tr('common.back')}>{'←'} {tr('common.back')}</Button>
      </header>
      <main className="scroll">
        <h1 className="screen-title">{tr('hist.title')}</h1>
        {error ? <p className="banner banner-error" role="alert">{error}</p> : null}
        {notice ? <p className="banner" role="status">{notice}</p> : null}
        {rows === null && !error ? <p className="empty" role="status">{tr('common.loading')}</p> : null}
        {rows !== null && rows.length === 0 ? <p className="empty" role="status">{tr('hist.empty')}</p> : null}
        {rows !== null && rows.length > 0 ? (
          <ul className="hist-list">
            {rows.map((v) => (
              <li key={`${v.index}-${v.at}`} className="hist-row">
                <div className="grow">
                  <div>{formatTimestamp(v.at, locale)}{v.newest ? ` · ${tr('hist.newest')}` : ''}</div>
                  <div className="muted small">{ago(v.at, now)}</div>
                  {confirm === v.index ? (
                    <div className="confirm" role="alertdialog" aria-label={tr('hist.restoreQ')}>
                      <span>{tr('hist.restoreQ')}</span>
                      <Button size="sm" variant="primary" disabled={busy} onClick={() => { void restore(v.index); }}>{tr('hist.restoreConfirm')}</Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>{tr('common.cancel')}</Button>
                    </div>
                  ) : null}
                </div>
                {confirm !== v.index ? (
                  <Button size="sm" onClick={() => setConfirm(v.index)}>{tr('hist.restore')}</Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {rows !== null && rows.length > 0 ? (
          <div className="danger-zone">
            {confirmClear ? (
              <div className="confirm" role="alertdialog" aria-label={tr('hist.clear')}>
                <span>{tr('hist.clearQ', { n: rows.length })}</span>
                <Button size="sm" variant="danger" disabled={busy} onClick={() => { void clearAll(); }}>{tr('hist.clear')}</Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmClear(false)}>{tr('common.cancel')}</Button>
              </div>
            ) : (
              <Button size="sm" variant="ghost" className="text-danger" onClick={() => setConfirmClear(true)}>{tr('hist.clear')}</Button>
            )}
          </div>
        ) : null}
      </main>
    </div>
  );
}

import { ArrowLeft, Check, Inbox as InboxIcon, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { call } from '../api';
import { Button } from '../components';
import { useI18n } from '../i18n';
import { isLockedError, normalizeInbox, shortAccountId } from '../logic';
import type { InboxRow } from '../logic';

export interface InboxProps {
  onBack: () => void;
  onCount: (n: number) => void;
  onAccepted: () => void;
  onLocked: () => void;
}

export function Inbox({ onBack, onCount, onAccepted, onLocked }: InboxProps) {
  const { tr } = useI18n();
  const [rows, setRows] = useState<InboxRow[] | null>(null);
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await call('shares.inbox', {});
    if (!r.ok) {
      setError(r.error === 'inbox-failed' ? tr('inbox.failed') : r.error);
      if (isLockedError(r.error)) onLocked();
      setRows((x) => x ?? []);
      return;
    }
    const list = normalizeInbox(r.data.shares);
    setError(null);
    setRows(list);
    setUnreadable(r.data.unreadable);
    onCount(list.length);
  }, [onCount, onLocked, tr]);

  useEffect(() => { void load(); }, [load]);

  // others need this id, and a published key, before they can send anything here
  const [myId, setMyId] = useState<string | null>(null);
  const [notReady, setNotReady] = useState<'inbox.syncOff' | 'inbox.notReady' | null>(null);
  useEffect(() => {
    void call('account.info', {}).then((r) => {
      if (!r.ok || !r.data.accountId) return;
      setMyId(r.data.accountId);
      void call('account.ensureKeypair', {}).then((k) => {
        if (k.ok && !k.data.ok) setNotReady(k.data.error === 'sync-off' ? 'inbox.syncOff' : 'inbox.notReady');
      });
    });
  }, []);

  const act = async (id: string, kind: 'accept' | 'dismiss') => {
    setBusyId(id);
    setNotice(null);
    const r = kind === 'accept' ? await call('shares.accept', { id }) : await call('shares.dismiss', { id });
    setBusyId(null);
    let failMsg: string | null = null;
    if (!r.ok) failMsg = r.error;
    else if (!r.data.ok) failMsg = ('error' in r.data && typeof r.data.error === 'string' && r.data.error) ? r.data.error : tr('inbox.actionFailed');
    if (failMsg !== null) {
      setError(failMsg);
      if (isLockedError(failMsg)) onLocked();
      return;
    }
    setError(null);
    if (kind === 'accept') { setNotice(tr('inbox.accepted')); onAccepted(); }
    await load();
  };

  const dropUnreadable = async () => {
    setBusyId('unreadable');
    for (const id of unreadable) {
      const r = await call('shares.dismiss', { id });
      if (!r.ok || !r.data.ok) { setError(tr('inbox.actionFailed')); break; }
    }
    setBusyId(null);
    await load();
  };

  return (
    <div className="screen">
      <header className="bar">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />{tr('common.back')}</Button>
        <h1 className="detail-title">{tr('inbox.title')}</h1>
      </header>
      {error ? (
        <p className="banner banner-error" role="alert">
          {error} <Button size="sm" variant="ghost" onClick={() => { void load(); }}>{tr('common.retry')}</Button>
        </p>
      ) : null}
      {notice ? <p className="banner" role="status">{notice}</p> : null}
      <main className="scroll">
        {myId ? (
          <div className="card share-row">
            <div className="wrap">
              <strong>{tr('inbox.myId')}</strong>
              <p className="muted small mono wrap">{myId}</p>
              <p className="muted small">{tr(notReady ?? 'inbox.myIdHint')}</p>
            </div>
            <Button size="sm" onClick={() => { void navigator.clipboard.writeText(myId).then(() => setNotice(tr('common.copied')), () => setNotice(tr('common.copyFailed'))); }}>{tr('common.copy')}</Button>
          </div>
        ) : null}
        {rows === null ? <p className="empty" role="status">{tr('common.loading')}</p> : null}
        {rows !== null && rows.length === 0 && !error ? <div className="empty"><InboxIcon size={28} className="empty-icon" aria-hidden="true" /><p>{tr('inbox.empty')}</p></div> : null}
        {rows !== null && rows.length > 0 ? (
          <ul className="card" aria-label={tr('inbox.title')}>
            {rows.map((s) => (
              <li key={s.id} className="share-row">
                <div className="wrap">
                  <strong>{s.title || tr('common.untitled')}</strong>
                  <p className="muted small">{tr('inbox.from', { from: shortAccountId(s.from) })}</p>
                </div>
                <Button size="sm" variant="primary" disabled={busyId === s.id} onClick={() => { void act(s.id, 'accept'); }}><Check size={14} aria-hidden="true" />{tr('inbox.accept')}</Button>
                <Button size="sm" variant="ghost" disabled={busyId === s.id} onClick={() => { void act(s.id, 'dismiss'); }}><X size={14} aria-hidden="true" />{tr('inbox.dismiss')}</Button>
              </li>
            ))}
          </ul>
        ) : null}
        {unreadable.length > 0 ? (
          <p className="banner" role="status">
            {tr('inbox.unreadable', { n: unreadable.length })}{' '}
            <Button size="sm" variant="ghost" disabled={busyId !== null} onClick={() => { void dropUnreadable(); }}>{tr('common.delete')}</Button>
          </p>
        ) : null}
      </main>
    </div>
  );
}

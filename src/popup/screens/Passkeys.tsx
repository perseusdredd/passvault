import { ArrowLeft, Fingerprint, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { PasskeySummary } from '@/lib/rpc';
import { call } from '../api';
import { Button } from '../components';
import { useI18n } from '../i18n';
import { formatTimestamp, isLockedError } from '../logic';

/** Passkey manager: rp, user, created; delete = existing soft delete (item goes to trash, restorable). */
export function Passkeys({ onBack, onLocked, onChanged }: {
  onBack: () => void;
  onLocked: () => void;
  onChanged: () => void;
}) {
  const { tr, locale } = useI18n();
  const [rows, setRows] = useState<PasskeySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fail = useCallback((e: string) => {
    if (isLockedError(e)) onLocked();
    else setError(e);
  }, [onLocked]);

  const load = useCallback(async () => {
    const r = await call('passkeys.list', {});
    if (!r.ok) return fail(r.error);
    setRows(r.data.passkeys);
  }, [fail]);

  useEffect(() => { void load(); }, [load]);

  const remove = async (id: string) => {
    setBusy(true);
    const r = await call('items.delete', { id });
    setBusy(false);
    setConfirming(null);
    if (!r.ok) return fail(r.error);
    setNotice(tr('pk.deleted'));
    onChanged();
    await load();
  };

  return (
    <div className="screen">
      <header className="bar">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />{tr('common.back')}</Button>
        <h1 className="screen-title">{tr('pk.title')}</h1>
      </header>
      <main className="scroll">
        {error ? <p className="banner banner-error" role="alert">{error}</p> : null}
        {notice ? <p className="banner" role="status">{notice}</p> : null}
        {rows === null && !error ? <p className="empty">{tr('common.loading')}</p> : null}
        {rows !== null && rows.length === 0 ? (
          <div className="empty"><Fingerprint size={28} className="empty-icon" aria-hidden="true" /><p>{tr('pk.empty')}</p></div>
        ) : null}
        {rows?.length ? (
          <ul className="card">
            {rows.map((p) => (
              <li key={p.id} className="pk-row">
                <div className="row">
                  <span className="row-main">
                    <span className="row-value pk-rp">{p.rpId}</span>
                    <span className="row-label pk-meta">{p.userName || tr('common.untitled')}</span>
                    <span className="row-label pk-meta">{tr('pk.created', { when: formatTimestamp(p.createdAt, locale) })}</span>
                  </span>
                  {confirming === p.id ? null : (
                    <div className="row-actions">
                      <button type="button" className="icon-btn" disabled={busy} onClick={() => setConfirming(p.id)}
                        aria-label={tr('pk.deleteN', { name: p.rpId })} title={tr('common.delete')}>
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
                {confirming === p.id ? (
                  <div className="wt-dup-confirm" role="alertdialog" aria-label={tr('pk.deleteN', { name: p.rpId })}>
                    <p className="row-label">{tr('pk.deleteConfirm')}</p>
                    <div className="wt-dup-actions">
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(null)}>{tr('common.cancel')}</Button>
                      <Button size="sm" variant="danger" disabled={busy} onClick={() => { void remove(p.id); }}>{tr('common.delete')}</Button>
                    </div>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </main>
    </div>
  );
}

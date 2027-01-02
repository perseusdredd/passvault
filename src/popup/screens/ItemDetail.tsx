import { Archive, ArchiveRestore, ArrowLeft, Copy, History, Link2, Pencil, Send, Star } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { VaultItem } from '@core/models/item';
import { call } from '../api';
import { Attachments, Button, CopyButton, PasswordField, ReadRow, TotpBadge } from '../components';
import { useI18n } from '../i18n';
import type { StringKey } from '../strings';
import { accountShareErrorKind, validateAccountId, duplicateItem, fieldLabelKey, formatTimestamp, groupFour, hasTotp, isGroupedField, hostOf, isLockedError, isSecretField, safeHref, sectionTitleKey, shareErrorKind, validateShareLink } from '../logic';
import { Avatar } from './ItemList';
import { focusKind, isEditKey } from '../shortcuts';

export interface ItemDetailProps {
  /** When it was last used on this device before this open (device-local). */
  lastUsed?: number;
  id: string;
  onBack: () => void;
  onEdit: (item: VaultItem) => void;
  onHistory: () => void;
  onChanged: () => void;
  onLocked: () => void;
}

export function ItemDetail({ id, onBack, onEdit, onHistory, onChanged, onLocked, lastUsed }: ItemDetailProps) {
  const { tr, typeName, ago, locale } = useI18n();
  const [duplicating, setDuplicating] = useState(false);
  // well-known English labels (templates, importers) shown in the UI language; stored data unchanged
  const fl = (label: string) => { const k = fieldLabelKey(label); return k ? tr(k as StringKey) : label; };
  const st = (title: string) => { const k = sectionTitleKey(title); return k ? tr(k as StringKey) : title; };
  const [item, setItem] = useState<VaultItem | null>(null);
  const [share, setShare] = useState<{ busy: boolean; url: string | null; error: string | null } | null>(null);
  const [acct, setAcct] = useState<{ open: boolean; value: string; busy: boolean; msg: string | null; ok: boolean }>({ open: false, value: '', busy: false, msg: null, ok: false });
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const fail = useCallback((msg: string) => {
    setError(msg);
    if (isLockedError(msg)) onLocked();
  }, [onLocked]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const r = await call('items.get', { id });
      if (!alive) return;
      if (!r.ok) return fail(r.error);
      if (!r.data.item) return setError(tr('detail.gone'));
      setItem(r.data.item);
    })();
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, fail]);

  const reveal = useCallback(async (fieldId: string): Promise<string | null> => {
    const r = await call('secret.reveal', { id, fieldId });
    if (!r.ok) { fail(r.error); return null; }
    return r.data.value;
  }, [id, fail]);

  const remove = async () => {
    const r = await call('items.delete', { id });
    if (!r.ok) return fail(r.error);
    onChanged();
    onBack();
  };

  const createShare = async () => {
    setShare({ busy: true, url: null, error: null });
    const r = await call('share.create', { itemId: id });
    const msg = !r.ok ? r.error : r.data.ok ? null : (r.data.error ?? 'failed');
    if (msg !== null) {
      const kind = shareErrorKind(msg);
      if (kind === 'locked') { onLocked(); return; }
      setShare({ busy: false, url: null, error: kind === 'noServer' ? tr('share.noServer') : tr('share.failed') });
      return;
    }
    const url = r.ok ? validateShareLink(r.data.url) : null;
    setShare(url ? { busy: false, url, error: null } : { busy: false, url: null, error: tr('share.invalid') });
  };

  const sendToAccount = async () => {
    const to = validateAccountId(acct.value);
    if (!to) { setAcct((a) => ({ ...a, msg: tr('acct.invalidId'), ok: false })); return; }
    setAcct((a) => ({ ...a, busy: true, msg: null, ok: false }));
    await call('account.ensureKeypair', {}); // best effort: lets this user receive shares too
    const r = await call('share.toAccount', { itemId: id, toAccountId: to });
    const msg = !r.ok ? r.error : r.data.ok ? null : (r.data.error ?? 'failed');
    if (msg === null) { setAcct((a) => ({ ...a, busy: false, msg: tr('acct.shared'), ok: true, value: '' })); return; }
    const kind = accountShareErrorKind(msg);
    if (kind === 'locked') { onLocked(); return; }
    const text = kind === 'noServer' ? tr('acct.noServer') : kind === 'noRecipient' ? tr('acct.noRecipient') : tr('acct.failed');
    setAcct((a) => ({ ...a, busy: false, msg: text, ok: false }));
  };

  // Ctrl+E opens the editor (not for passkeys, which have no editor; not while typing in a field)
  useEffect(() => {
    if (!item || item.type === 'passkey') return;
    const onKey = (e: KeyboardEvent) => {
      if (!isEditKey(e) || focusKind(document.activeElement) === 'field') return;
      e.preventDefault();
      onEdit(item);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [item, onEdit]);

  const toggle = async (flag: 'favorite' | 'archived') => {
    if (!item) return;
    // from the vault, not from this screen: a sync or another window may have changed the item since it was opened
    const cur = await call('items.get', { id });
    if (!cur.ok) return fail(cur.error);
    if (!cur.data.item) return fail(tr('detail.gone'));
    const next = { ...cur.data.item, [flag]: !item[flag], updatedAt: Date.now() };
    const r = await call('items.save', { item: next });
    if (!r.ok) return fail(r.error);
    setItem(next);
    onChanged();
  };

  // copy saved at once, then opened in the editor (rename or change it there)
  const duplicate = async () => {
    if (!item) return;
    setDuplicating(true);
    const copy = duplicateItem(item, tr('detail.copySuffix'));
    const r = await call('items.save', { item: copy });
    setDuplicating(false);
    if (!r.ok) { if (isLockedError(r.error)) onLocked(); return; }
    onChanged?.();
    onEdit({ ...copy, id: r.data.id });
  };

  return (
    <div className="screen">
      <header className="bar">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />{tr('common.back')}</Button>
        <div className="bar-spacer" />
        {item ? (
          <>
            <button type="button" className="icon-btn" onClick={() => { void toggle('favorite'); }} aria-pressed={item.favorite} aria-label={item.favorite ? tr('detail.favRemove') : tr('detail.favAdd')}>
              <Star size={16} aria-hidden="true" fill={item.favorite ? 'currentColor' : 'none'} />
            </button>
            <Button size="sm" variant="ghost" onClick={onHistory} title={tr('detail.history')}><History size={15} aria-hidden="true" /><span className="lbl">{tr('detail.history')}</span></Button>
            <Button size="sm" variant="ghost" onClick={() => { void createShare(); }} disabled={share?.busy} title={tr('detail.share')}><Link2 size={15} aria-hidden="true" /><span className="lbl">{tr('detail.share')}</span></Button>
            <Button size="sm" variant="ghost" onClick={() => setAcct((a) => ({ ...a, open: !a.open, msg: null }))} aria-expanded={acct.open} title={tr('acct.share')}><Send size={15} aria-hidden="true" /><span className="lbl">{tr('acct.share')}</span></Button>
            <Button size="sm" variant="primary" onClick={() => onEdit(item)}><Pencil size={14} aria-hidden="true" />{tr('common.edit')}</Button>
          </>
        ) : null}
      </header>

      {error ? <p className="banner banner-error" role="alert">{error}</p> : null}
      {!item && !error ? <p className="empty" role="status">{tr('common.loading')}</p> : null}

      {item ? (
        <main className="scroll">
          <div className="detail-head">
            <Avatar item={item} />
            <div>
              <h1 className="detail-title">{item.title || tr('common.untitled')}</h1>
              <p className="muted">{typeName(item.type)}{item.tags.length ? ` · ${item.tags.join(', ')}` : ''}</p>
            </div>
          </div>

          {acct.open ? (
            <section className="card share-panel" aria-label={tr('acct.title')}>
              <div className="card-title">{tr('acct.title')}</div>
              <form onSubmit={(e) => { e.preventDefault(); void sendToAccount(); }}>
                <label>
                  <span className="muted small">{tr('acct.idLabel')}</span>
                  <input type="text" value={acct.value} autoComplete="off" spellCheck={false} onChange={(e) => setAcct((a) => ({ ...a, value: e.target.value, msg: null }))} />
                </label>
                <Button size="sm" variant="primary" type="submit" disabled={acct.busy}>{acct.busy ? tr('acct.sending') : tr('acct.send')}</Button>
              </form>
              {acct.msg ? <p className={acct.ok ? 'banner' : 'banner banner-error'} role={acct.ok ? 'status' : 'alert'}>{acct.msg}</p> : null}
            </section>
          ) : null}

          {share ? (
            <section className="card share-panel" aria-label={tr('share.title')}>
              <div className="card-title">{tr('share.title')}</div>
              {share.busy ? <p className="empty" role="status">{tr('share.creating')}</p> : null}
              {share.error ? <p className="banner banner-error" role="alert">{share.error}</p> : null}
              {share.url ? (
                <>
                  <p className="banner banner-warn" role="alert">{tr('share.warning')}</p>
                  <ReadRow label={tr('share.linkLabel')} actions={<CopyButton label={tr('share.copyLink')} getValue={share.url} />}>
                    <span className="wrap mono">{share.url}</span>
                  </ReadRow>
                </>
              ) : null}
              <Button size="sm" variant="ghost" onClick={() => setShare(null)}>{tr('share.close')}</Button>
            </section>
          ) : null}

          <div className="card">
            {item.sections.flatMap((s) => [
              s.title ? <div key={`${s.id}-t`} className="card-title">{st(s.title)}</div> : null,
              ...s.fields.map((f) => {
                if (f.kind === 'otp' && !item.totp) {
                  return (
                    <ReadRow key={`${s.id}-${f.id}`} label={fl(f.label)} actions={<CopyButton label={fl(f.label)} getValue={() => reveal(f.id)} />}>
                      <PasswordField label={fl(f.label)} value="" loadSecret={() => reveal(f.id)} />
                    </ReadRow>
                  );
                }
                const grouped = isGroupedField(item.type, f);
                if (isSecretField(f)) {
                  return (
                    <ReadRow key={`${s.id}-${f.id}`} label={fl(f.label)} actions={<CopyButton label={fl(f.label)} getValue={() => reveal(f.id)} />}>
                      <PasswordField label={fl(f.label)} value="" loadSecret={() => reveal(f.id)} {...(grouped ? { display: groupFour } : {})} />
                    </ReadRow>
                  );
                }
                if (f.value === '') return null;
                const href = f.kind === 'url' ? safeHref(f.value) : null;
                return (
                  <ReadRow key={`${s.id}-${f.id}`} label={fl(f.label)} actions={<CopyButton label={fl(f.label)} getValue={f.value} />}>
                    {href ? <a href={href} target="_blank" rel="noopener noreferrer">{f.value}</a> : <span className={grouped ? 'wrap mono' : 'wrap'}>{grouped ? groupFour(f.value) : f.value}</span>}
                  </ReadRow>
                );
              }),
            ])}

            {item.uris.map((u, i) => {
              const href = safeHref(u.href);
              return (
                <ReadRow key={`uri-${i}`} label={i === 0 ? tr('detail.website') : tr('detail.websiteN', { n: i + 1 })} actions={<CopyButton label={tr('detail.websiteLc')} getValue={u.href} />}>
                  {href ? <a href={href} target="_blank" rel="noopener noreferrer">{hostOf(u.href)}</a> : <span className="wrap">{u.href}</span>}
                </ReadRow>
              );
            })}

            {hasTotp(item) ? (
              <ReadRow label={tr('detail.otp')}><TotpBadge itemId={item.id} onLocked={onLocked} /></ReadRow>
            ) : null}

            {item.notes ? (
              <ReadRow label={tr('detail.notes')}><span className="wrap notes">{item.notes}</span></ReadRow>
            ) : null}
          </div>

          <Attachments itemId={item.id} onLocked={onLocked} />

          <p className="muted small detail-dates">
            {item.createdAt > 0 ? <span>{tr('detail.created', { when: formatTimestamp(item.createdAt, locale) })}</span> : null}
            <span>{tr('detail.updated', { when: ago(item.updatedAt, Date.now()) })}</span>
            {lastUsed ? <span>{tr('detail.lastUsed', { when: ago(lastUsed, Date.now()) })}</span> : null}
          </p>

          {item.archived ? <p className="muted small" role="status">{tr('detail.archivedNote')}</p> : null}
          {item.type !== 'passkey' ? (
            <div className="detail-actions">
              <Button size="sm" variant="ghost" disabled={duplicating} onClick={() => { void duplicate(); }}>
                <Copy size={14} aria-hidden="true" />{tr('detail.duplicate')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => { void toggle('archived'); }}>
                {item.archived ? <ArchiveRestore size={14} aria-hidden="true" /> : <Archive size={14} aria-hidden="true" />}
                {item.archived ? tr('detail.unarchive') : tr('detail.archive')}
              </Button>
            </div>
          ) : null}

          <div className="danger-zone">
            {confirmDelete ? (
              <div className="confirm" role="alertdialog" aria-label={tr('detail.confirmDelete')}>
                <span>{tr('detail.trashQ')}</span>
                <Button size="sm" variant="danger" onClick={() => { void remove(); }}>{tr('common.delete')}</Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>{tr('common.cancel')}</Button>
              </div>
            ) : (
              <Button size="sm" variant="ghost" className="text-danger" onClick={() => setConfirmDelete(true)}>{tr('detail.deleteItem')}</Button>
            )}
          </div>
        </main>
      ) : null}
    </div>
  );
}

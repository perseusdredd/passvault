import { useCallback, useEffect, useRef, useState } from 'react';
import { call } from '../api';
import { useT } from '../i18n';
import {
  attachErrorKind, dataUrlToBase64, formatBytes, normalizeMime, safeFileName, validateAttachFile,
} from '../logic';
import { Button } from './Button';

interface Row { id: string; name: string; mime: string; size: number }

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(new Error('read'));
    fr.onload = () => resolve(typeof fr.result === 'string' ? dataUrlToBase64(fr.result) : '');
    fr.readAsDataURL(file);
  });
}

function b64ToBlob(b64: string, mime: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export function Attachments({ itemId, onLocked }: { itemId: string; onLocked: () => void }) {
  const tr = useT();
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const fail = useCallback((msg: string | undefined) => {
    const k = attachErrorKind(msg);
    if (k === 'locked') { onLocked(); return; }
    setError(k === 'tooLarge' ? tr('attach.tooLarge') : tr('attach.failed'));
  }, [onLocked, tr]);

  const refresh = useCallback(async () => {
    const r = await call('attach.list', { itemId });
    if (!r.ok) return fail(r.error);
    setRows(r.data.attachments);
  }, [itemId, fail]);

  useEffect(() => { void refresh(); }, [refresh]);

  const onPick = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    const v = validateAttachFile(file.size);
    if (v) { setError(tr(v === 'empty' ? 'attach.empty' : 'attach.tooLarge')); return; }
    setBusy(true);
    try {
      const dataB64 = await readAsBase64(file);
      if (!dataB64) { setError(tr('attach.readFailed')); return; }
      const r = await call('attach.add', { itemId, name: safeFileName(file.name), mime: normalizeMime(file.type), dataB64 });
      if (!r.ok) return fail(r.error);
      if (!r.data.ok) return fail(r.data.error);
      await refresh();
    } catch {
      setError(tr('attach.readFailed'));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  const download = async (row: Row) => {
    setError(null);
    const r = await call('attach.get', { itemId, attachmentId: row.id });
    if (!r.ok) return fail(r.error);
    if (r.data.dataB64 === null) return setError(tr('attach.failed'));
    try {
      const url = URL.createObjectURL(b64ToBlob(r.data.dataB64, normalizeMime(r.data.mime ?? row.mime)));
      const a = document.createElement('a');
      a.href = url;
      a.download = safeFileName(r.data.name ?? row.name);
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setError(tr('attach.failed'));
    }
  };

  const remove = async (id: string) => {
    setConfirmId(null);
    const r = await call('attach.remove', { itemId, attachmentId: id });
    if (!r.ok) return fail(r.error);
    if (!r.data.ok) return setError(tr('attach.failed'));
    await refresh();
  };

  return (
    <section className="card" aria-label={tr('attach.title')}>
      <div className="card-title">{tr('attach.title')}</div>
      {error ? <p className="banner banner-error" role="alert">{error}</p> : null}
      {rows.length === 0 ? <p className="muted small">{tr('attach.none')}</p> : (
        <ul className="attach-list">
          {rows.map((row) => (
            <li key={row.id} className="attach-row">
              <span className="wrap">{row.name} <span className="muted small">({formatBytes(row.size)})</span></span>
              {confirmId === row.id ? (
                <span className="confirm" role="alertdialog" aria-label={tr('attach.removeQ')}>
                  <span>{tr('attach.removeQ')}</span>
                  <Button size="sm" variant="danger" onClick={() => { void remove(row.id); }}>{tr('common.delete')}</Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmId(null)}>{tr('common.cancel')}</Button>
                </span>
              ) : (
                <span>
                  <Button size="sm" aria-label={tr('attach.download', { name: row.name })} onClick={() => { void download(row); }}>{'↓'}</Button>
                  <Button size="sm" variant="ghost" aria-label={tr('attach.remove', { name: row.name })} onClick={() => setConfirmId(row.id)}>{'✕'}</Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <input ref={input} type="file" hidden aria-label={tr('attach.add')} onChange={(e) => { void onPick(e.target.files?.[0]); }} />
      <Button size="sm" disabled={busy} onClick={() => input.current?.click()}>{busy ? tr('attach.adding') : tr('attach.add')}</Button>
    </section>
  );
}

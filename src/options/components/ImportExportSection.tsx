import { useState } from 'react';
import { rpc } from '@/lib/rpc';
import type { VaultItem } from '@core/models/item';
import type { Settings } from '@core/models/settings';
import { encryptExport, exportCsv, exportJson } from '@core/portability';
import { Button } from './Button';
import {
  errorMessage, exportFileMeta, label, parseEncryptedImport, parseImportFile, previewItems, typeCountsText, type ImportPreview, type StringKey,
} from '../logic';

type Msg = { kind: 'idle' } | { kind: 'ok'; msg: string } | { kind: 'error'; msg: string };
interface Pending { preview: ImportPreview; items: VaultItem[]; leftOut: string[] }

export function ImportExportSection({ locale }: { locale: Settings['locale'] }) {
  const L = (k: StringKey) => label(locale, k);
  const [msg, setMsg] = useState<Msg>({ kind: 'idle' });
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState<string | null>(null); // encrypted file text awaiting its password
  const [importPw, setImportPw] = useState('');
  const [exportPw, setExportPw] = useState('');

  const showParsed = (parsed: Awaited<ReturnType<typeof parseEncryptedImport>>) => {
    if (!parsed.ok) {
      setMsg({ kind: 'error', msg: L(parsed.error) });
      return;
    }
    setMsg({ kind: 'idle' });
    setPending({ preview: previewItems(parsed.format, parsed.items), items: parsed.items, leftOut: parsed.leftOut ?? [] });
  };

  const handleFile = async (file: File | undefined) => {
    setPending(null);
    setLocked(null);
    setImportPw('');
    if (!file) return;
    try {
      const parsed = await parseImportFile(file);
      if (!parsed.ok && parsed.error === 'needPassword') {
        setLocked(await file.text());
        setMsg({ kind: 'idle' });
      } else showParsed(parsed);
    } catch (e) {
      setMsg({ kind: 'error', msg: `${L('importFail')} ${errorMessage(e, locale)}` });
    }
  };

  const unlockImport = async () => {
    if (locked === null || busy) return;
    setBusy(true);
    try {
      const parsed = await parseEncryptedImport(locked, importPw);
      if (parsed.ok) {
        setLocked(null);
        setImportPw('');
      }
      showParsed(parsed);
    } finally {
      setBusy(false);
    }
  };

  const confirmImport = async () => {
    if (!pending || busy) return;
    setBusy(true);
    try {
      const { imported, skipped, filesLeft } = await rpc('items.import', { items: pending.items });
      setMsg({ kind: 'ok', msg: `${imported} ${L('imported')}${skipped ? ` · ${skipped} ${L('importSkipped')}` : ''}${filesLeft ? ` · ${L('syncFullLeft')}: ${filesLeft.join(', ')}` : ''}` });
      setPending(null);
    } catch (e) {
      setMsg({ kind: 'error', msg: `${L('importFail')} ${errorMessage(e, locale)}` });
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (format: 'json' | 'csv' | 'encrypted') => {
    if (busy) return;
    if (format === 'encrypted' && exportPw.length < 8) {
      setMsg({ kind: 'error', msg: L('exportPwShort') });
      return;
    }
    setBusy(true);
    try {
      const { items: metas } = await rpc('items.list', {});
      const items: VaultItem[] = [];
      for (const m of metas) {
        const { item } = await rpc('items.get', { id: m.id });
        if (item) items.push(item);
      }
      const content = format === 'encrypted' ? await encryptExport(exportJson(items), exportPw)
        : format === 'json' ? exportJson(items) : exportCsv(items);
      const { filename, mime } = exportFileMeta(format);
      const url = URL.createObjectURL(new Blob([content], { type: mime }));
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (format === 'encrypted') setExportPw('');
      setMsg({ kind: 'ok', msg: `${items.length} ${L('exported')}` });
    } catch (e) {
      setMsg({ kind: 'error', msg: `${L('exportFail')} ${errorMessage(e, locale)}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <label className="pv-row">
        <span>{L('importFile')}</span>
        <input
          type="file"
          accept=".csv,.json,.txt,.1pux,image/*"
          disabled={busy}
          onChange={(e) => {
            const input = e.target;
            void handleFile(input.files?.[0]).finally(() => {
              input.value = '';
            });
          }}
        />
      </label>

      {locked !== null && (
        <form className="pv-preview" onSubmit={(e) => { e.preventDefault(); void unlockImport(); }}>
          <p className="pv-msg" role="status">{L('needPassword')}</p>
          <label className="pv-row">
            <span>{L('exportPassword')}</span>
            <input type="password" autoComplete="off" value={importPw} disabled={busy} autoFocus
              onChange={(e) => setImportPw(e.target.value)} />
          </label>
          <div className="pv-actions">
            <Button type="submit" variant="primary" disabled={busy || !importPw}>{L('decrypt')}</Button>
            <Button disabled={busy} onClick={() => { setLocked(null); setImportPw(''); setMsg({ kind: 'idle' }); }}>{L('cancel')}</Button>
          </div>
        </form>
      )}

      {pending && (
        <div className="pv-preview" role="status">
          <h3>{L('preview')}</h3>
          <p>
            {L('detected')}: <b>{pending.preview.format}</b> · {pending.preview.count} {L('previewCount')}
          </p>
          {pending.preview.byType.length > 1 ? <p className="pv-hint">{typeCountsText(locale, pending.preview.byType)}</p> : null}
          <ul className="pv-list">
            {pending.preview.titles.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
          {pending.leftOut.length ? <p className="pv-msg pv-warn">{L('leftOut')}: {pending.leftOut.join(', ')}</p> : null}
          <div className="pv-actions">
            <Button variant="primary" disabled={busy} onClick={() => void confirmImport()}>
              {L('confirmImport')}
            </Button>
            <Button disabled={busy} onClick={() => setPending(null)}>{L('cancel')}</Button>
          </div>
        </div>
      )}

      <label className="pv-row">
        <span>{L('exportPassword')}</span>
        <input type="password" autoComplete="new-password" value={exportPw} disabled={busy}
          onChange={(e) => setExportPw(e.target.value)} />
      </label>
      <div className="pv-actions">
        <Button variant="primary" disabled={busy} onClick={() => void handleExport('encrypted')}>
          {L('exportBtn')}: {L('exportEncrypted')}
        </Button>
      </div>
      <p className="pv-msg pv-warn" role="note">{L('exportWarn')}</p>
      <div className="pv-actions">
        <Button disabled={busy} onClick={() => void handleExport('json')}>
          {L('exportBtn')}: {L('exportJson')}
        </Button>
        <Button disabled={busy} onClick={() => void handleExport('csv')}>
          {L('exportBtn')}: {L('exportCsv')}
        </Button>
      </div>
      <p className="pv-hint">{L('exportCsvNote')}</p>
      {msg.kind !== 'idle' && (
        <p className={`pv-msg pv-${msg.kind}`} role="status">
          {msg.msg}
        </p>
      )}
    </>
  );
}

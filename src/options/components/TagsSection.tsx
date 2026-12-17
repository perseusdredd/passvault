import { useCallback, useEffect, useState } from 'react';
import { rpc } from '@/lib/rpc';
import type { Settings } from '@core/models/settings';
import { Button } from './Button';
import { label, tagCounts, type StringKey } from '../logic';

/** Rename or delete a tag on every item that carries it. Needs the vault unlocked. */
export function TagsSection({ locale }: { locale: Settings['locale'] }) {
  const L = (k: StringKey) => label(locale, k);
  const [tags, setTags] = useState<Array<[string, number]> | null>(null);
  const [locked, setLocked] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setTags(tagCounts((await rpc('items.list', {})).items));
      setLocked(false);
    } catch {
      setLocked(true);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const act = async (fn: () => Promise<{ ok: boolean; changed: number }>) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      setMsg(r.ok ? { kind: 'ok', text: `${L('tagsDone')}: ${r.changed}` } : { kind: 'error', text: L('tagsInvalid') });
      if (r.ok) { setEditing(null); setDeleting(null); }
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
      await load();
    }
  };

  if (locked) return <p className="pv-hint">{L('tagsLocked')}</p>;
  if (tags === null) return <p className="pv-hint">{L('loading')}</p>;
  return (
    <>
      {msg && <p className={`pv-msg pv-${msg.kind}`} role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</p>}
      {tags.length === 0 ? <p className="pv-hint">{L('tagsNone')}</p> : (
        <ul className="pv-list pv-tags">
          {tags.map(([tag, n]) => (
            <li key={tag}>
              {editing === tag ? (
                <form onSubmit={(e) => { e.preventDefault(); void act(() => rpc('tags.rename', { from: tag, to: draft })); }}>
                  <input type="text" aria-label={L('tagsNewName')} value={draft} maxLength={40} autoFocus onChange={(e) => setDraft(e.target.value)} />
                  <Button type="submit" variant="primary" disabled={busy || !draft.trim()}>{L('tagsSave')}</Button>
                  <Button disabled={busy} onClick={() => setEditing(null)}>{L('accCancel')}</Button>
                </form>
              ) : deleting === tag ? (
                <div className="pv-actions" role="alertdialog" aria-label={L('tagsDeleteConfirm')}>
                  <span>#{tag}: {L('tagsDeleteConfirm')}</span>
                  <Button disabled={busy} onClick={() => setDeleting(null)}>{L('accCancel')}</Button>
                  <Button variant="primary" disabled={busy} onClick={() => void act(() => rpc('tags.delete', { tag }))}>{L('tagsDelete')}</Button>
                </div>
              ) : (
                <>
                  <span>#{tag} <span className="pv-hint">({n})</span></span>
                  <Button disabled={busy} onClick={() => { setMsg(null); setDeleting(null); setEditing(tag); setDraft(tag); }}>{L('tagsRename')}</Button>
                  <Button disabled={busy} onClick={() => { setMsg(null); setEditing(null); setDeleting(tag); }}>{L('tagsDelete')}</Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

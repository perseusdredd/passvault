import { AtSign, FolderPlus, Plus, QrCode, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Field as FieldModel, ItemType, Section, Uri, VaultItem } from '@core/models/item';
import { call } from '../api';
import { draft, type Draft } from '../draft';
import { useI18n } from '../i18n';
import type { StringKey } from '../strings';
import { Button, Field, PasswordField } from '../components';
import {
  EDITABLE_TYPES, FIELD_KINDS, fieldInputType, fieldLabelKey, isLockedError, isSecretField, newId, newItem,
  editorGenRequest, editorKeyAction, GEN_PREFS_KEY, ibanValid, parseGenPrefs, parseTags, prepareForSave, validateItem, withoutTotpTwin,
} from '../logic';

const URI_MATCHES: Uri['match'][] = ['host', 'domain', 'startsWith', 'exact', 'regex', 'never'];

export interface ItemEditorProps {
  /** Existing item id to edit, or null to create. */
  id: string | null;
  initialType?: ItemType;
  /** New item only: put this into its first password field (from the generator). */
  initialPassword?: string;
  onCancel: () => void;
  onSaved: (id: string) => void;
  onLocked: () => void;
}

export function ItemEditor({ id, initialType = 'login', initialPassword, onCancel: cancel, onSaved: saved, onLocked }: ItemEditorProps) {
  const { tr, typeName } = useI18n();
  const fl = (label: string) => { const k = fieldLabelKey(label); return k ? tr(k as StringKey) : label; };
  const [item, setItem] = useState<VaultItem | null>(null);
  const [totpInput, setTotpInput] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [restored, setRestored] = useState(false);
  const stored = useRef<Uri[]>([]);
  const initial = useRef<string | null>(null);
  const live = useRef<Draft | null>(null);
  const onCancel = useCallback(() => { live.current = null; cancel(); }, [cancel]);
  const onSaved = (i: string) => { live.current = null; saved(i); };
  useEffect(() => () => { draft.kept = live.current; }, []);
  const [aliasReady, setAliasReady] = useState(false);
  const [aliasBusy, setAliasBusy] = useState(false);
  const qrInput = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const importQr = useCallback(async (file: Blob | undefined) => {
    if (!file) return;
    try {
      // jsQR is large and only needed here: load it on first use.
      setTotpInput(await (await import('../qrImage')).otpauthFromImageFile(file));
      setErrors(({ totp: _gone, ...rest }) => rest);
    } catch (e) {
      const m = (e as Error).message;
      setErrors((prev) => ({ ...prev, totp: tr(m === 'manyOtp' ? 'edit.totpQrMany' : m === 'notOtpauth' ? 'edit.totpQrBad' : 'edit.totpQrNone') }));
    }
  }, [tr]);

  const fail = useCallback((msg: string) => {
    setBanner(msg);
    if (isLockedError(msg)) onLocked();
  }, [onLocked]);

  useEffect(() => {
    void call('alias.status', {}).then((r) => setAliasReady(r.ok && r.data.ready));
  }, []);

  // Reuse hint for the login's password: compared in the background, debounced while typing.
  const pwField = item && (item.type === 'login' || item.type === 'password')
    ? item.sections.flatMap((s) => s.fields).find((f) => f.kind === 'password') : undefined;
  const pwValue = pwField?.value ?? '';
  const [reuse, setReuse] = useState(0);
  useEffect(() => {
    setReuse(0);
    if (!pwValue) return;
    let current = true; // a slower answer for an older value must not land after the value changed
    const t = window.setTimeout(() => {
      void call('items.passwordUses', { password: pwValue, ...(id ? { exceptId: id } : {}) }).then((r) => { if (current) setReuse(r.ok ? r.data.count : 0); });
    }, 400);
    return () => { current = false; window.clearTimeout(t); };
  }, [pwValue, id]);

  // Load the item (edit) or build a blank one (create).
  useEffect(() => {
    let alive = true;
    const d = draft.kept;
    draft.kept = null;
    if (d && d.id === id) {
      initial.current = d.initial;
      stored.current = d.stored;
      setItem(d.item);
      setTotpInput(d.totp);
      setTagsInput(d.tags);
      setRestored(true);
      return;
    }
    void (async () => {
      if (id === null) {
        const v = await call('vaults.list', {});
        const vaultId = v.ok ? (v.data.vaults[0]?.id ?? 'default') : 'default';
        const blank = newItem(initialType, vaultId, newId(), Date.now());
        const pw = initialPassword ? blank.sections.flatMap((s) => s.fields).find((f) => f.kind === 'password') : undefined;
        if (pw) pw.value = initialPassword!;
        if (alive) setItem(blank);
        return;
      }
      const r = await call('items.get', { id });
      if (!alive) return;
      if (!r.ok) return fail(r.error);
      const loaded = r.data.item;
      if (!loaded) return setBanner(tr('detail.gone'));
      // Concealed values are fetched through secret.reveal so edits start from the real value.
      const sections = await Promise.all(loaded.sections.map(async (s) => ({
        ...s,
        fields: await Promise.all(s.fields.map(async (fl) => {
          if (!isSecretField(fl) && fl.kind !== 'otp') return fl;
          const rv = await call('secret.reveal', { id, fieldId: fl.id });
          return rv.ok && rv.data.value !== null ? { ...fl, value: rv.data.value } : fl;
        })),
      })));
      if (!alive) return;
      stored.current = loaded.uris;
      setItem(withoutTotpTwin({ ...loaded, sections }));
      setTotpInput(loaded.totp ?? '');
      setTagsInput(loaded.tags.join(', '));
    })();
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, initialType, fail]);

  // Ctrl+S saves, Esc cancels (a second Esc within 3 s when there are unsaved changes)
  const snapshot = item ? JSON.stringify([item, tagsInput, totpInput]) : null;
  useEffect(() => { if (snapshot !== null && initial.current === null) initial.current = snapshot; }, [snapshot]);
  const dirty = snapshot !== null && initial.current !== null && snapshot !== initial.current;
  useEffect(() => { live.current = dirty && item ? { id, type: item.type, item, totp: totpInput, tags: tagsInput, initial: initial.current!, stored: stored.current } : null; });
  const [armed, setArmed] = useState(false);
  const saveRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 3000);
    return () => window.clearTimeout(t);
  }, [armed]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const a = editorKeyAction(e, dirty, armed);
      if (!a) return;
      e.preventDefault();
      if (a === 'save') saveRef.current();
      else if (a === 'cancel') onCancel();
      else setArmed(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dirty, armed, onCancel]);

  if (!item) {
    return (
      <div className="screen">
        <header className="bar"><Button variant="ghost" size="sm" onClick={onCancel}><X size={15} aria-hidden="true" />{tr('common.cancel')}</Button></header>
        {banner ? <p className="banner banner-error" role="alert">{banner}</p> : <p className="empty" role="status">{tr('common.loading')}</p>}
      </div>
    );
  }

  const patch = (p: Partial<VaultItem>) => setItem((cur) => (cur ? { ...cur, ...p } : cur));

  const patchField = (sid: string, fid: string, p: Partial<FieldModel>) =>
    setItem((cur) => cur && ({
      ...cur,
      sections: cur.sections.map((s) => (s.id !== sid ? s : {
        ...s, fields: s.fields.map((f) => (f.id === fid ? { ...f, ...p } : f)),
      })),
    }));

  const removeField = (sid: string, fid: string) =>
    setItem((cur) => cur && ({
      ...cur,
      sections: cur.sections.map((s) => (s.id !== sid ? s : { ...s, fields: s.fields.filter((f) => f.id !== fid) })),
    }));

  const addField = (sid?: string) =>
    setItem((cur) => {
      if (!cur) return cur;
      const field: FieldModel = { id: newId(), label: '', kind: 'text', value: '' };
      if (cur.sections.length === 0) {
        return { ...cur, sections: [{ id: 'main', fields: [field] }] };
      }
      const target = sid ?? cur.sections[0]?.id;
      return { ...cur, sections: cur.sections.map((s) => (s.id === target ? { ...s, fields: [...s.fields, field] } : s)) };
    });

  const addSection = () =>
    setItem((cur) => cur && ({
      ...cur,
      sections: [...cur.sections, { id: newId(), title: '', fields: [] } as Section],
    }));

  const generateAlias = async (sid: string, fid: string, href: string) => {
    let hostname: string | undefined;
    try { hostname = new URL(href).hostname || undefined; } catch { /* no usable URL: alias without a label */ }
    setAliasBusy(true);
    const r = await call('alias.generate', hostname ? { hostname } : {});
    setAliasBusy(false);
    if (!r.ok) return fail(r.error);
    if (!r.data.ok || !r.data.alias) return fail(tr('edit.aliasFailed', { code: r.data.error ?? '?' }));
    patchField(sid, fid, { value: r.data.alias });
  };

  const generate = async (sid: string, fid: string) => {
    const f = item?.sections.find((s) => s.id === sid)?.fields.find((x) => x.id === fid);
    const pin = !!f && (f.id === 'pin' || /^pin$/i.test(f.label.trim()));
    const r = await call('generator.password', editorGenRequest(parseGenPrefs(localStorage.getItem(GEN_PREFS_KEY)), pin));
    if (!r.ok) return fail(r.error);
    patchField(sid, fid, { value: r.data.password });
  };

  const save = async () => {
    const v = validateItem(item, totpInput, stored.current);
    setErrors(Object.fromEntries(Object.entries(v.codes).map(([k, c]) => [k, tr(`val.${c}` as StringKey)])));
    if (!v.ok) { setTimeout(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()); return; } // also brings it into view
    setSaving(true);
    setBanner(null);
    const toSave = prepareForSave({ ...item, tags: parseTags(tagsInput) }, totpInput, Date.now());
    const r = await call('items.save', { item: toSave });
    setSaving(false);
    if (!r.ok) return fail(r.error);
    if (!r.data.ok) return setBanner(tr('edit.saveFailed'));
    onSaved(r.data.id || toSave.id);
  };
  saveRef.current = () => { if (!saving) void save(); };

  const isNew = id === null;
  const isLogin = item.type === 'login';
  const uriHref = item.uris[0]?.href ?? '';

  return (
    <form ref={form} className="screen" onSubmit={(e) => { e.preventDefault(); void save(); }} noValidate>
      <header className="bar">
        <Button variant="ghost" size="sm" onClick={onCancel}><X size={15} aria-hidden="true" />{tr('common.cancel')}</Button>
        <div className="bar-spacer" />
        <Button type="submit" variant="primary" size="sm" disabled={saving}>{saving ? tr('common.saving') : tr('common.save')}</Button>
      </header>

      {banner ? <p className="banner banner-error" role="alert">{banner}</p> : null}
      {armed ? <p className="banner" role="status">{tr('edit.escAgain')}</p> : null}
      {restored ? <p className="banner" role="status">{tr('edit.restored')}</p> : null}
      <main className="scroll">
        <h1 className="screen-title">{isNew ? tr('edit.newItem') : tr('edit.editItem')}</h1>

        {isNew ? (
          <Field label={tr('edit.type')}>
            {(p) => (
              <select {...p} className="input" value={item.type} onChange={(e) => {
                const t = e.target.value as ItemType;
                const next = newItem(t, item.vaultId, item.id, item.createdAt);
                // keep what was already typed: title, notes, site and the fields both types have
                const typed = new Map(item.sections.flatMap((s) => s.fields).map((f) => [f.id, f.value]));
                for (const f of next.sections.flatMap((s) => s.fields)) f.value = typed.get(f.id) ?? f.value;
                setItem({ ...next, title: item.title, ...(item.notes ? { notes: item.notes } : {}), ...(t === 'login' ? { uris: item.uris } : {}) });
                if (t !== 'login') setTotpInput('');
              }}>
                {EDITABLE_TYPES.map((t) => <option key={t} value={t}>{typeName(t)}</option>)}
              </select>
            )}
          </Field>
        ) : null}

        <Field label={tr('edit.title')} {...(errors.title ? { error: errors.title } : {})}>
          {(p) => (
            <input {...p} className="input" value={item.title} onChange={(e) => patch({ title: e.target.value })} autoFocus autoComplete="off" />
          )}
        </Field>

        {isLogin ? (
          <Field label={tr('edit.website')} {...(errors.uri ? { error: errors.uri } : {})}>
            {(p) => (
              <input {...p} className="input" type="text" inputMode="url" placeholder="example.com" value={uriHref}
                onChange={(e) => patch({ uris: [{ href: e.target.value, match: item.uris[0]?.match ?? 'host' }, ...item.uris.slice(1)] })}
                autoComplete="off" />
            )}
          </Field>
        ) : null}
        {isLogin ? (
          <Field label={tr('edit.match')}>
            {(p) => (
              <select {...p} className="input" value={item.uris[0]?.match ?? 'host'}
                onChange={(e) => patch({ uris: [{ href: item.uris[0]?.href ?? '', match: e.target.value as Uri['match'] }, ...item.uris.slice(1)] })}>
                {URI_MATCHES.map((m) => <option key={m} value={m}>{tr(`match.${m}`)}</option>)}
              </select>
            )}
          </Field>
        ) : null}

        {item.sections.map((s) => (
          <fieldset className="group" key={s.id}>
            {s.title !== undefined && s.id !== 'main' ? (
              <legend>
                <input className="input input-inline" aria-label={tr('edit.sectionTitle')} placeholder={tr('edit.sectionTitle')} value={s.title}
                  onChange={(e) => setItem((cur) => cur && ({ ...cur, sections: cur.sections.map((x) => (x.id === s.id ? { ...x, title: e.target.value } : x)) }))} />
              </legend>
            ) : null}
            {s.fields.map((f) => {
              const err = errors[`label:${f.id}`];
              const custom = !/^(username|password|cardholder|number|expiry|cvv|pin|firstName|lastName|email|phone|address|bankName|holder|iban|swift)$/.test(f.id);
              const ibanBad = f.id === 'iban' && f.value.trim() !== '' && !ibanValid(f.value);
              const hint = ibanBad ? tr('edit.ibanInvalid') : f.id === pwField?.id && reuse > 0 ? tr('edit.reused', { n: reuse }) : null;
              return (
                <div className="editor-field" key={f.id}>
                  {custom ? (
                    <div className="editor-field-meta">
                      <input className="input" aria-label={tr('edit.fieldName')} placeholder={tr('edit.fieldName')} value={f.label}
                        onChange={(e) => patchField(s.id, f.id, { label: e.target.value })} aria-invalid={!!err || undefined} />
                      <select className="input" aria-label={tr('edit.fieldType')} value={f.kind}
                        onChange={(e) => {
                          const kind = e.target.value as FieldModel['kind'];
                          patchField(s.id, f.id, kind === 'password' ? { kind, concealed: true } : { kind, concealed: false });
                        }}>
                        {FIELD_KINDS.map((k) => <option key={k.kind} value={k.kind}>{tr(`kind.${k.kind}` as StringKey)}</option>)}
                      </select>
                      <button type="button" className="icon-btn" aria-label={tr('edit.removeField', { name: f.label || '' }).trim()} onClick={() => removeField(s.id, f.id)}>
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </div>
                  ) : null}
                  {err ? <p className="field-error" role="alert">{err}</p> : null}
                  <Field label={f.label ? fl(f.label) : tr('edit.value')} {...(hint ? { hint } : {})}>
                    {(p) => isSecretField(f) ? (
                      <PasswordField id={p.id} label={f.label ? fl(f.label) : tr('edit.valueLc')} value={f.value}
                        onChange={(v) => patchField(s.id, f.id, { value: v })}
                        onGenerate={() => { void generate(s.id, f.id); }}
                        showStrength={f.id === 'password'} />
                    ) : f.kind === 'address' ? (
                      <textarea id={p.id} className="input" rows={2} value={f.value} onChange={(e) => patchField(s.id, f.id, { value: e.target.value })} />
                    ) : aliasReady && isLogin && (f.id === 'username' || f.kind === 'email') ? (
                      <div className="pw-row">
                        <input id={p.id} className="input" type={fieldInputType(f.kind, f.concealed)} value={f.value}
                          onChange={(e) => patchField(s.id, f.id, { value: e.target.value })} autoComplete="off" />
                        <button type="button" className="icon-btn" disabled={aliasBusy} aria-busy={aliasBusy || undefined}
                          aria-label={tr('edit.alias', { label: f.label || tr('edit.valueLc') })} title={tr('edit.aliasTitle')}
                          onClick={() => { void generateAlias(s.id, f.id, uriHref); }}>
                          <AtSign size={15} aria-hidden="true" />
                        </button>
                      </div>
                    ) : (
                      <input id={p.id} className="input" type={fieldInputType(f.kind, f.concealed)} value={f.value}
                        placeholder={f.kind === 'monthYear' ? tr('edit.monthYear') : undefined}
                        inputMode={f.kind === 'number' ? 'numeric' : undefined}
                        onChange={(e) => patchField(s.id, f.id, { value: e.target.value })} autoComplete="off" />
                    )}
                  </Field>
                </div>
              );
            })}
            <Button size="sm" variant="ghost" className="add-btn" onClick={() => addField(s.id)}><Plus size={14} aria-hidden="true" />{tr('edit.addField')}</Button>
          </fieldset>
        ))}

        <div className="add-row">
          {item.sections.length === 0 && item.type !== 'secureNote' ? (
            <Button size="sm" variant="ghost" onClick={() => addField()}><Plus size={14} aria-hidden="true" />{tr('edit.addField')}</Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={addSection}><FolderPlus size={14} aria-hidden="true" />{tr('edit.addSection')}</Button>
        </div>

        {isLogin ? (
          <Field label={tr('edit.totp')} hint={tr('edit.totpHint')} {...(errors.totp ? { error: errors.totp } : {})}>
            {(p) => (
              <div className="pw-row">
                <input {...p} className="input mono" value={totpInput} onChange={(e) => setTotpInput(e.target.value)} autoComplete="off" spellCheck={false}
                  onPaste={(e) => {
                    const img = Array.from(e.clipboardData.files).find((f) => f.type.startsWith('image/'));
                    if (img) { e.preventDefault(); void importQr(img); }
                  }} />
                <input ref={qrInput} type="file" accept="image/*" hidden aria-label={tr('edit.totpQr')}
                  onChange={(e) => { void importQr(e.target.files?.[0]); e.target.value = ''; }} />
                <button type="button" className="icon-btn" aria-label={tr('edit.totpQr')} title={tr('edit.totpQr')} onClick={() => qrInput.current?.click()}>
                  <QrCode size={15} aria-hidden="true" />
                </button>
              </div>
            )}
          </Field>
        ) : null}

        <Field label={tr('edit.notes')}>
          {(p) => (
            <textarea {...p} className="input" rows={item.type === 'secureNote' ? 8 : 3} value={item.notes ?? ''} onChange={(e) => patch({ notes: e.target.value })} />
          )}
        </Field>

        <Field label={tr('edit.tags')} hint={tr('edit.tagsHint')}>
          {(p) => (
            <input {...p} className="input" value={tagsInput} onChange={(e) => setTagsInput(e.target.value)} autoComplete="off" />
          )}
        </Field>
      </main>
    </form>
  );
}

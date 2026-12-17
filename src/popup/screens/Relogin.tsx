import { useCapsLock } from '@/lib/capslock';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { call } from '../api';
import { Button, Field, PasswordField } from '../components';
import { useI18n } from '../i18n';
import { isLockedError } from '../logic';
import type { StringKey } from '../strings';

const KNOWN = ['rate-limited', 'network'];

/** Sign this device back in to sync after its server login was dropped (401). The local vault stays. */
export function Relogin({ onBack, onDone, onLocked }: { onBack: () => void; onDone: () => void; onLocked: () => void }) {
  const { tr } = useI18n();
  const caps = useCapsLock();
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void call('account.info', {}).then((r) => { if (r.ok) setEmail(r.data.email ?? ''); });
  }, []);

  const submit = async () => {
    setBusy(true);
    setError(null);
    const r = await call('account.relogin', { masterPassword: pw });
    setBusy(false);
    if (!r.ok) { if (isLockedError(r.error)) onLocked(); else setError(r.error); return; }
    if (r.data.ok) { setPw(''); onDone(); return; }
    const code = r.data.error ?? 'other';
    if (code === 'locked') { onLocked(); return; }
    setError(code === 'wrong-credentials' ? tr('relogin.wrong') : tr(`signin.err.${KNOWN.includes(code) ? code : 'other'}` as StringKey));
  };

  return (
    <div className="screen">
      <header className="bar">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />{tr('common.back')}</Button>
        <h1 className="screen-title">{tr('relogin.title')}</h1>
      </header>
      <main className="scroll">
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
          <div className="hero-icon" aria-hidden="true"><span><RefreshCw size={28} /></span></div>
          <p className="muted">{tr('relogin.body')}</p>
          <Field label={tr('signin.email')}>
            {(p) => <input {...p} className="input" type="email" autoComplete="username" value={email} readOnly />}
          </Field>
          <Field label={tr('unlock.master')} {...(error ? { error } : {})}>
            {(p) => <PasswordField id={p.id} label={tr('unlock.master')} value={pw} onChange={setPw} />}
          </Field>
          {caps ? <p className="field-hint caps-warn" role="status">{tr('common.capsLock')}</p> : null}
          <Button type="submit" variant="primary" block disabled={busy || !pw}>{busy ? tr('signin.busy') : tr('signin.submit')}</Button>
        </form>
      </main>
    </div>
  );
}

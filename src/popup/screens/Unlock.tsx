import { FAILED_UNLOCKS_KEY, unlockErrorText } from '../logic';
import { useCapsLock } from '@/lib/capslock';
import logo from '@/assets/logo.png';
import { useEffect, useState } from 'react';
import { call } from '../api';
import { Button, Field } from '../components';
import { useT } from '../i18n';
import { unlockFlow, webAuthn } from '../quickunlock';
import type { StoredQuickUnlock } from '../quickunlock';

/** Hand the count of wrong attempts since the last unlock to the vault screen (shown once). */
function noteFailed(n: number | undefined): void {
  if (n && n > 0) sessionStorage.setItem(FAILED_UNLOCKS_KEY, String(n));
}

export function Unlock({ onUnlocked }: { onUnlocked: () => void }) {
  const tr = useT();
  const caps = useCapsLock();
  const [pw, setPw] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [qu, setQu] = useState<StoredQuickUnlock | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const r = await call('quickunlock.get', {});
      if (alive && r.ok && r.data.credentialId && r.data.prfSalt && r.data.sealed) setQu(r.data);
    })();
    return () => { alive = false; };
  }, []);

  // Any failure silently falls back to the password field.
  const bio = async () => {
    if (!qu) return;
    setBusy(true); setError(null);
    try {
      const master = await unlockFlow(webAuthn, qu);
      if (master) {
        const r = await call('vault.unlock', { masterPassword: master });
        if (r.ok && r.data.ok) { noteFailed(r.data.failed); onUnlocked(); return; }
        setError(r.ok ? unlockErrorText(r.data.error, tr) : r.error);
      }
    } catch { /* fall back to password */ }
    setBusy(false);
  };

  const submit = async () => {
    if (!pw) { setError(tr('unlock.enter')); return; }
    setBusy(true);
    setError(null);
    const r = await call('vault.unlock', { masterPassword: pw });
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    if (!r.data.ok) { setError(unlockErrorText(r.data.error, tr)); return; }
    setPw('');
    noteFailed(r.data.failed);
    onUnlocked();
  };

  return (
    <main className="screen center">
      <form className="contents" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <div className="brand"><img src={logo} alt="PassVault" width={72} height={72} /></div>
        <h1 className="screen-title">{tr('unlock.title')}</h1>
        <Field label={tr('unlock.master')} {...(error ? { error } : {})}>
          {(p) => (
            <input {...p} className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)}
              autoFocus autoComplete="current-password" />
          )}
        </Field>
        {caps ? <p className="field-hint caps-warn" role="status">{tr('common.capsLock')}</p> : null}
        <Button type="submit" variant="primary" block disabled={busy}>{busy ? tr('unlock.busy') : tr('unlock.button')}</Button>
        {qu ? <Button type="button" block disabled={busy} onClick={() => { void bio(); }}>{tr('qu.unlockButton')}</Button> : null}
      </form>
    </main>
  );
}

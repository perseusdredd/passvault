import { ArrowLeft, Fingerprint } from 'lucide-react';
import { useEffect, useState } from 'react';
import { call } from '../api';
import { Button, Field } from '../components';
import { useT } from '../i18n';
import { enrollFlow, quickUnlockErrorKey, webAuthn } from '../quickunlock';

/** Settings screen: enable/disable biometric (WebAuthn PRF) quick-unlock. */
export function QuickUnlockSettings({ onBack }: { onBack: () => void }) {
  const tr = useT();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [asking, setAsking] = useState(false);
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const r = await call('quickunlock.status', {});
      if (alive) setEnabled(r.ok ? r.data.enabled : false);
    })();
    return () => { alive = false; };
  }, []);

  const enable = async () => {
    if (!pw) { setError(tr('unlock.enter')); return; }
    setBusy(true); setError(null); setInfo(null);
    try {
      // Verify the password first so a wrong one is never sealed.
      const v = await call('vault.unlock', { masterPassword: pw });
      if (!v.ok) { setError(v.error); return; }
      if (!v.data.ok) { setError(tr('qu.wrongPassword')); return; }
      const saved = await enrollFlow(webAuthn, 'PassVault', pw);
      const r = await call('quickunlock.save', saved);
      if (!r.ok) { setError(r.error); return; }
      setEnabled(true); setAsking(false); setInfo(tr('qu.enabled'));
    } catch (e) {
      setError(tr(quickUnlockErrorKey(e)));
    } finally {
      setPw(''); setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true); setError(null); setInfo(null);
    const r = await call('quickunlock.disable', {});
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    setEnabled(false); setInfo(tr('qu.disabled'));
  };

  return (
    <div className="screen">
      <header className="bar">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />{tr('common.back')}</Button>
        <h1 className="screen-title">{tr('qu.enrollTitle')}</h1>
      </header>
      <main className="scroll">
        {error ? <p className="banner banner-error" role="alert">{error}</p> : null}
        {info ? <p className="banner" role="status">{info}</p> : null}
        <div className="hero-icon" data-on={enabled || undefined} aria-hidden="true"><span><Fingerprint size={28} /></span></div>
        {enabled === null ? <p className="empty" role="status">{tr('common.loading')}</p> : enabled ? (
          <Button block disabled={busy} onClick={() => { void disable(); }}>{tr('qu.disable')}</Button>
        ) : asking ? (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); void enable(); }} noValidate>
            <p className="muted">{tr('qu.enrollHint')}</p>
            <Field label={tr('unlock.master')}>
              {(p) => (
                <input {...p} className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)}
                  autoFocus autoComplete="current-password" />
              )}
            </Field>
            <Button type="submit" variant="primary" block disabled={busy}>{busy ? tr('qu.busy') : tr('qu.confirm')}</Button>
          </form>
        ) : (
          <Button variant="primary" block onClick={() => { setAsking(true); setInfo(null); }}>{tr('qu.enable')}</Button>
        )}
      </main>
    </div>
  );
}

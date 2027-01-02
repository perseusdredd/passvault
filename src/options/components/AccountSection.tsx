import { useCallback, useEffect, useState } from 'react';
import { rpc } from '@/lib/rpc';
import type { Settings } from '@core/models/settings';
import { Button } from './Button';
import { label, type StringKey } from '../logic';

const ERRORS: Record<string, StringKey> = {
  'wrong-password': 'accErrPassword',
  'invalid-code': 'accErrCode',
  'email-taken': 'accErrTaken',
  'rate-limited': 'accErrRate',
  network: 'accErrNetwork',
  'invalid-email': 'accErrEmail',
  'invalid-server': 'urlInvalid',
};

/** Email account: put this vault on the PassVault server so every device signs in to the same vault. */
export function AccountSection({ locale, onLinked }: { locale: Settings['locale']; onLinked?: () => void }) {
  const L = (k: StringKey) => label(locale, k);
  const [info, setInfo] = useState<{ email: string | null; serverUrl: string } | null>(null);
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [confirming, setConfirming] = useState<'others' | 'this' | null>(null);

  const refresh = useCallback(async () => {
    const i = await rpc('account.info', {});
    setInfo(i);
    setServerUrl((s) => s || i.serverUrl);
  }, []);
  useEffect(() => void refresh().catch(() => undefined), [refresh]);

  const fail = (error?: string) =>
    setMsg({ kind: 'error', text: `${L('accFail')} ${error && ERRORS[error] ? L(ERRORS[error]) : (error ?? '')}`.trim() });

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const sendCode = () =>
    run(async () => {
      const r = await rpc('account.requestCode', { serverUrl: serverUrl.trim(), email: email.trim() });
      if (!r.ok) return fail(r.error);
      setStep('code');
      setMsg({ kind: 'ok', text: L('accCodeSent') });
    });

  const create = () =>
    run(async () => {
      const r = await rpc('account.signup', { serverUrl: serverUrl.trim(), email: email.trim(), code: code.trim(), masterPassword: pw });
      setPw('');
      if (!r.ok) return fail(r.error);
      setMsg({ kind: 'ok', text: L('accCreated') });
      await refresh();
      onLinked?.();
    });

  if (info === null) return <p className="pv-hint">{L('loading')}</p>;
  const signOutOthers = () =>
    run(async () => {
      setConfirming(null);
      const r = await rpc('account.signOutOthers', {});
      if (!r.ok) return fail(r.error);
      setMsg({ kind: 'ok', text: `${L('accOthersDone')} (${r.removed ?? 0}).` });
    });

  const signOutHere = () =>
    run(async () => {
      setConfirming(null);
      await rpc('account.signOutSync', {});
      setMsg({ kind: 'ok', text: L('accThisDone') });
      onLinked?.(); // the sync section re-reads its (now empty) state
    });

  if (info.email) {
    return (
      <>
        <div className="pv-statusbox" role="status">
          <span>
            {L('accSignedIn')}: <b>{info.email}</b>
          </span>
          <span className="pv-hint">{L('accSignedInHint')}</span>
        </div>
        <p className="pv-hint">{L('accOthersHint')}</p>
        {msg && (
          <p className={`pv-msg pv-${msg.kind}`} role={msg.kind === 'error' ? 'alert' : 'status'}>
            {msg.text}
          </p>
        )}
        {confirming ? (
          <div className="pv-actions" role="alertdialog" aria-label={L(confirming === 'others' ? 'accOthersConfirm' : 'accThisConfirm')}>
            <span>{L(confirming === 'others' ? 'accOthersConfirm' : 'accThisConfirm')}</span>
            <Button disabled={busy} onClick={() => setConfirming(null)}>{L('accCancel')}</Button>
            <Button variant="primary" disabled={busy} onClick={() => void (confirming === 'others' ? signOutOthers() : signOutHere())}>
              {L(confirming === 'others' ? 'accOthers' : 'accThis')}
            </Button>
          </div>
        ) : (
          <div className="pv-actions">
            <Button disabled={busy} onClick={() => { setMsg(null); setConfirming('others'); }}>{L('accOthers')}</Button>
            <Button disabled={busy} onClick={() => { setMsg(null); setConfirming('this'); }}>{L('accThis')}</Button>
          </div>
        )}
      </>
    );
  }

  return (
    <fieldset className="pv-fieldset" disabled={busy} aria-busy={busy}>
      <p className="pv-hint">{L('accIntro')}</p>
      {msg && (
        <p className={`pv-msg pv-${msg.kind}`} role={msg.kind === 'error' ? 'alert' : 'status'}>
          {msg.text}
        </p>
      )}
      <form
        className="pv-subform"
        onSubmit={(e) => {
          e.preventDefault();
          void (step === 'email' ? sendCode() : create());
        }}
      >
        <label className="pv-row">
          <span>{L('accEmail')}</span>
          <input name="acc-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} readOnly={step === 'code'} required />
        </label>
        {step === 'code' && (
          <>
            <label className="pv-row">
              <span>{L('accCode')}</span>
              <input name="acc-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} required />
            </label>
            <label className="pv-row">
              <span>{L('accMaster')}</span>
              <input name="acc-master" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
            </label>
          </>
        )}
        <details>
          <summary className="pv-hint">{L('accAdvanced')}</summary>
          <label className="pv-row">
            <span>{L('serverUrl')}</span>
            <input name="acc-server" type="url" inputMode="url" value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} />
          </label>
        </details>
        <div className="pv-actions">
          {step === 'code' && (
            <Button onClick={() => { setStep('email'); setCode(''); setMsg(null); }}>{L('accBack')}</Button>
          )}
          <Button type="submit" variant="primary">{step === 'email' ? L('accSendCode') : L('accCreate')}</Button>
        </div>
      </form>
    </fieldset>
  );
}

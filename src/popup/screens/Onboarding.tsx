import { useCapsLock } from '@/lib/capslock';
import logo from '@/assets/logo.png';
import { useEffect, useState } from 'react';
import { call, copyText } from '../api';
import { Button, Field, PasswordField } from '../components';
import { useT } from '../i18n';
import { passwordStrength } from '../logic';
import type { StringKey } from '../strings';

export const MIN_MASTER_LENGTH = 10;

/** Create a vault, then show the Secret Key exactly once. */
export function Onboarding({ onDone }: { onDone: () => void }) {
  const tr = useT();
  const caps = useCapsLock();
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [secretKey, setSecretKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [ack, setAck] = useState(false);
  // web app (iPhone): most people arrive with an account made on another device
  const [mode, setMode] = useState<'create' | 'signin'>(() => (document.documentElement.dataset.pvWeb ? 'signin' : 'create'));

  const submit = async () => {
    if (pw.length < MIN_MASTER_LENGTH) { setError(tr('onb.minLength', { n: MIN_MASTER_LENGTH })); return; }
    if (pw !== confirm) { setError(tr('onb.mismatch')); return; }
    setBusy(true);
    setError(null);
    const r = await call('vault.create', { masterPassword: pw });
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    if (!r.data.ok) { setError(tr('onb.createFailed')); return; }
    setPw('');
    setConfirm('');
    setSecretKey(r.data.secretKey);
  };

  if (secretKey !== null) {
    return (
      <main className="screen center">
        <h1 className="screen-title">{tr('onb.keyTitle')}</h1>
        <p className="muted">
          {tr('onb.keyBody')}
        </p>
        <output className="secret-key mono" aria-label={tr('onb.keyLabel')}>{secretKey}</output>
        <Button block onClick={() => { void copyText(secretKey, 60).then(setCopied); }}>
          {copied ? tr('common.copied') : tr('onb.copyKey')}
        </Button>
        <label className="check">
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          <span>{tr('onb.ack')}</span>
        </label>
        <Button variant="primary" block disabled={!ack} onClick={() => { setSecretKey(null); onDone(); }}>{tr('onb.saved')}</Button>
      </main>
    );
  }

  if (mode === 'signin') return <SignIn onDone={onDone} onBack={() => setMode('create')} />;

  const s = passwordStrength(pw);
  return (
    <main className="screen center">
      <form className="contents" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <div className="brand"><img src={logo} alt="PassVault" width={72} height={72} /></div>
        <h1 className="screen-title">{tr('onb.createTitle')}</h1>
        <p className="muted">{tr('onb.createBody')}</p>
        <Field label={tr('unlock.master')}>
          {(p) => <PasswordField id={p.id} label={tr('onb.masterLabel')} value={pw} onChange={setPw} showStrength />}
        </Field>
        {caps ? <p className="field-hint caps-warn" role="status">{tr('common.capsLock')}</p> : null}
        <Field label={tr('onb.confirm')} {...(error ? { error } : {})}>
          {(p) => (
            <input {...p} className="input" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
          )}
        </Field>
        <Button type="submit" variant="primary" block disabled={busy || s.score === 0}>{busy ? tr('onb.creating') : tr('onb.create')}</Button>
        <Button variant="ghost" block onClick={() => setMode('signin')}>{tr('onb.haveAccount')}</Button>
      </form>
    </main>
  );
}

const SIGNIN_ERRORS = ['wrong-credentials', 'invalid-secret-key', 'local-vault-not-empty', 'empty-account', 'rate-limited', 'network', 'storage-full', 'invalid-email', 'invalid-server'];

/** New device: email + master password + Secret Key → the account's vault, unlocked. */
function SignIn({ onDone, onBack }: { onDone: () => void; onBack: () => void }) {
  const tr = useT();
  const caps = useCapsLock();
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [sk, setSk] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // web app: the server that serves the page is the account server (connect-src 'self' allows only it)
    const web = document.documentElement.dataset.pvWeb ? location.origin : '';
    void call('account.info', {}).then((r) => { if (r.ok) setServerUrl((u) => u || web || r.data.serverUrl); });
  }, []);

  const submit = async () => {
    setBusy(true);
    setError(null);
    const r = await call('account.login', { serverUrl: serverUrl.trim(), email: email.trim(), masterPassword: pw, secretKey: sk });
    setBusy(false);
    if (r.ok && r.data.ok) { setPw(''); setSk(''); onDone(); return; }
    const code = r.ok ? r.data.error ?? '' : '';
    setError(tr(`signin.err.${SIGNIN_ERRORS.includes(code) ? code : 'other'}` as StringKey));
  };

  return (
    <main className="screen center">
      <form className="contents" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <div className="brand"><img src={logo} alt="PassVault" width={72} height={72} /></div>
        <h1 className="screen-title">{tr('signin.title')}</h1>
        <p className="muted">{tr('signin.body')}</p>
        <Field label={tr('signin.email')}>
          {(p) => <input {...p} className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field label={tr('unlock.master')}>
          {(p) => <PasswordField id={p.id} label={tr('onb.masterLabel')} value={pw} onChange={setPw} />}
        </Field>
        {caps ? <p className="field-hint caps-warn" role="status">{tr('common.capsLock')}</p> : null}
        <Field label={tr('signin.secretKey')} {...(error ? { error } : {})}>
          {(p) => <input {...p} name="secret-key" className="input mono" autoComplete="off" spellCheck={false} value={sk} onChange={(e) => setSk(e.target.value)} />}
        </Field>
        <details>
          <summary className="muted small">{tr('signin.advanced')}</summary>
          <Field label={tr('signin.server')}>
            {(p) => <input {...p} className="input" type="url" value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} />}
          </Field>
        </details>
        <Button type="submit" variant="primary" block disabled={busy || !email || !pw || !sk}>{busy ? tr('signin.busy') : tr('signin.submit')}</Button>
        <Button variant="ghost" block onClick={onBack}>{tr('onb.newVault')}</Button>
      </form>
    </main>
  );
}

import { useCapsLock } from '@/lib/capslock';
import { useState } from 'react';
import { rpc } from '@/lib/rpc';
import type { Settings } from '@core/models/settings';
import { Button } from './Button';
import {
  classifyChangePw, hasErrors, label, passwordStrength, validateChangePassword,
  type ChangePwErrors, type ChangePwOutcome, type PwStrength, type StringKey,
} from '../logic';

type Result = { kind: 'idle' } | { kind: 'ok'; msg: string } | { kind: 'error'; msg: string };

const STRENGTH_KEY: Record<Exclude<PwStrength, 'empty'>, StringKey> = {
  weak: 'pwStrengthWeak', fair: 'pwStrengthFair', good: 'pwStrengthGood', strong: 'pwStrengthStrong',
};

/** Change master password. Values live in component state only; cleared after every submit; never logged. */
export function ChangePasswordForm({ locale }: { locale: Settings['locale'] }) {
  const L = (k: StringKey) => label(locale, k);
  const caps = useCapsLock();
  const [oldPw, setOldPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errs, setErrs] = useState<ChangePwErrors>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>({ kind: 'idle' });

  const strength = passwordStrength(newPw);

  const submit = async () => {
    if (busy) return;
    const e = validateChangePassword({ oldPassword: oldPw, newPassword: newPw, confirm });
    setErrs(e);
    if (hasErrors(e)) return;
    setBusy(true);
    setResult({ kind: 'idle' });
    let outcome: ChangePwOutcome;
    try {
      outcome = classifyChangePw(await rpc('vault.changePassword', { oldPassword: oldPw, newPassword: newPw }));
    } catch (err) {
      outcome = classifyChangePw({ thrown: err instanceof Error ? err.message : '' });
    }
    setOldPw('');
    setNewPw('');
    setConfirm('');
    setResult(outcome === 'success' ? { kind: 'ok', msg: L('pwDone') } : { kind: 'error', msg: L(outcome) });
    setBusy(false);
  };

  const field = (
    key: 'oldPassword' | 'newPassword' | 'confirm', text: StringKey, value: string,
    set: (v: string) => void, autoComplete: string,
  ) => {
    const ek = errs[key];
    return (
      <div className="pv-row">
        <span id={`pv-${key}`}>{L(text)}</span>
        <input
          type="password"
          aria-labelledby={`pv-${key}`}
          value={value}
          autoComplete={autoComplete}
          aria-invalid={ek ? true : undefined}
          onChange={(ev) => set(ev.target.value)}
        />
        {ek && <span className="pv-msg pv-error" role="alert">{L(ek)}</span>}
      </div>
    );
  };

  return (
    <form
      onSubmit={(ev) => {
        ev.preventDefault();
        void submit();
      }}
    >
      <fieldset className="pv-fieldset" disabled={busy} aria-busy={busy}>
        <h3>{L('changePw')}</h3>
        {field('oldPassword', 'pwOld', oldPw, setOldPw, 'current-password')}
        {field('newPassword', 'pwNew', newPw, setNewPw, 'new-password')}
        {caps ? <p className="pv-hint pv-warn" role="status">{L('capsLock')}</p> : null}
        {strength !== 'empty' && (
          <p className="pv-hint" aria-live="polite">
            {L('pwStrength')}: <b>{L(STRENGTH_KEY[strength])}</b>
          </p>
        )}
        <p className="pv-hint">{L('pwHint')}</p>
        {field('confirm', 'pwConfirm', confirm, setConfirm, 'new-password')}
        {result.kind !== 'idle' && (
          <p className={`pv-msg pv-${result.kind}`} role={result.kind === 'error' ? 'alert' : 'status'}>
            {result.msg}
          </p>
        )}
        <Button variant="primary" type="submit">
          {busy ? L('working') : L('pwSubmit')}
        </Button>
      </fieldset>
    </form>
  );
}

import { Eye, EyeOff, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import type { StringKey } from '../strings';
import { maskValue, passwordStrength, strengthKey } from '../logic';

export interface PasswordFieldProps {
  id?: string;
  label: string;
  value: string;
  onChange?: (v: string) => void;
  /** Detail mode: lazily fetch the secret (secret.reveal) when the user clicks reveal. */
  loadSecret?: () => Promise<string | null>;
  onGenerate?: () => void;
  showStrength?: boolean;
  invalid?: boolean;
  describedBy?: string;
  /** Detail mode: how a revealed value is shown (e.g. grouped digits); copying is unaffected. */
  display?: (v: string) => string;
}

/** Concealed value with reveal/hide. Editable when `onChange` is provided. */
export function PasswordField({
  id, label, value, onChange, loadSecret, onGenerate, showStrength, invalid, describedBy, display,
}: PasswordFieldProps) {
  const tr = useT();
  const [shown, setShown] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Auto-hide after 20s, or as soon as the window loses focus or is hidden, so a revealed secret
  // does not linger on screen (switching apps, minimising, popup left open behind another window).
  useEffect(() => {
    if (!shown) return;
    const hide = () => { setShown(false); setSecret(null); };
    const onVis = () => { if (document.visibilityState === 'hidden') hide(); };
    const t = window.setTimeout(hide, 20_000);
    window.addEventListener('blur', hide);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('blur', hide);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [shown]);

  const toggle = async () => {
    if (shown) { setShown(false); setSecret(null); return; }
    if (loadSecret) {
      setBusy(true);
      const v = await loadSecret();
      setBusy(false);
      setSecret(v ?? '');
    }
    setShown(true);
  };

  const strength = showStrength && onChange ? passwordStrength(value) : null;

  if (onChange) {
    return (
      <div className="pw">
        <div className="pw-row">
          <input
            id={id}
            className="input mono"
            type={shown ? 'text' : 'password'}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            aria-label={id ? undefined : label}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
          />
          <button type="button" className="icon-btn" onClick={() => setShown((s) => !s)} aria-pressed={shown} aria-label={shown ? tr('pw.hide', { label }) : tr('pw.show', { label })}>
            <span aria-hidden="true">{shown ? <EyeOff size={16} /> : <Eye size={16} />}</span>
          </button>
          {onGenerate ? (
            <button type="button" className="icon-btn" onClick={onGenerate} aria-label={tr('pw.generate', { label })} title={tr('pw.generateTitle')}>
              <span aria-hidden="true"><RefreshCw size={15} /></span>
            </button>
          ) : null}
        </div>
        {strength ? (
          <div className="strength" data-score={strength.score}>
            <div className="strength-bar" aria-hidden="true"><span style={{ width: value ? `${(strength.score + 1) * 20}%` : 0 }} /></div>
            <span className="strength-label">{tr(`strength.${strengthKey(strength.label)}` as StringKey)}</span>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="pw-row pw-read">
      <span className="mono pw-text" aria-live="polite">
        {shown ? (display ? display(secret ?? '') : (secret ?? '')) : maskValue()}
      </span>
      <button type="button" className="icon-btn" disabled={busy} onClick={() => { void toggle(); }} aria-pressed={shown} aria-label={shown ? tr('pw.hide', { label }) : tr('pw.reveal', { label })}>
        <span aria-hidden="true">{shown ? <EyeOff size={16} /> : <Eye size={16} />}</span>
      </button>
    </div>
  );
}

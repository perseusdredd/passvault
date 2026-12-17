import { ArrowLeft, Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GeneratorOptions } from '@/lib/rpc';
import { call } from '../api';
import { Button, CopyButton } from '../components';
import { useI18n } from '../i18n';
import type { StringKey } from '../strings';
import { GEN_LENGTH as LENGTH, GEN_PREFS_KEY, genRequest, parseGenPrefs, passwordStrength, strengthKey } from '../logic';

type Kind = GeneratorOptions['kind'];
const KINDS: Kind[] = ['password', 'passphrase', 'pin'];

/**
 * Standalone generator. History = values the user copied; it lives in the parent (VaultScreen)
 * state, so it is memory only and gone on lock or when the popup closes.
 */
export function Generator({ onBack, history, onCopied, onUse }: {
  onBack: () => void;
  history: string[];
  onCopied: (v: string) => void;
  /** Start a new login with this value as its password. */
  onUse?: (v: string) => void;
}) {
  const { tr } = useI18n();
  const [prefs] = useState(() => parseGenPrefs(localStorage.getItem(GEN_PREFS_KEY)));
  const [kind, setKind] = useState<Kind>(prefs.kind);
  const [size, setSize] = useState<Record<Kind, number>>(prefs.size);
  const [uppercase, setUppercase] = useState(prefs.uppercase);
  const [digits, setDigits] = useState(prefs.digits);
  const [symbols, setSymbols] = useState(prefs.symbols);
  const [avoidAmbiguous, setAvoidAmbiguous] = useState(prefs.avoidAmbiguous);
  const [separator, setSeparator] = useState(prefs.separator);
  // remember the settings on this device (never the generated values)
  useEffect(() => {
    localStorage.setItem(GEN_PREFS_KEY, JSON.stringify({ kind, size, uppercase, digits, symbols, avoidAmbiguous, separator }));
  }, [kind, size, uppercase, digits, symbols, avoidAmbiguous, separator]);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const regenerate = useCallback(async () => {
    const opts = genRequest({ kind, size, uppercase, digits, symbols, avoidAmbiguous, separator });
    const mine = ++seq.current;
    const r = await call('generator.password', opts);
    if (mine !== seq.current) return; // slider moved again; drop the stale answer
    if (!r.ok) { setError(r.error); return; }
    setError(null);
    setValue(r.data.password);
  }, [kind, size, uppercase, digits, symbols, avoidAmbiguous, separator]);

  useEffect(() => { void regenerate(); }, [regenerate]);

  const strength = value ? passwordStrength(value) : null;
  const [min, max] = LENGTH[kind];
  const toggle = (label: StringKey, on: boolean, set: (v: boolean) => void) => (
    <label className="check"><input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />{tr(label)}</label>
  );

  return (
    <div className="screen">
      <header className="bar">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />{tr('common.back')}</Button>
        <h1 className="screen-title">{tr('gen.title')}</h1>
      </header>
      <main className="scroll gen">
        <div className="chips" role="group" aria-label={tr('gen.kind')}>
          {KINDS.map((k) => (
            <button key={k} type="button" className="chip" aria-pressed={kind === k} onClick={() => setKind(k)}>{tr(`gen.${k}`)}</button>
          ))}
        </div>

        <div className="card">
          <div className="row">
            <output className="row-main row-value mono gen-value" aria-label={tr('gen.result')} aria-live="polite">{value}</output>
            <div className="row-actions">
              <button type="button" className="icon-btn" onClick={() => { void regenerate(); }} aria-label={tr('gen.regenerate')} title={tr('gen.regenerate')}>
                <RefreshCw size={16} aria-hidden="true" />
              </button>
              <CopyButton getValue={value} label={tr('gen.result')} onCopied={() => onCopied(value)} />
            </div>
          </div>
          {strength ? (
            <div className="row">
              <div className="strength row-main" data-score={strength.score}>
                <div className="strength-bar" aria-hidden="true"><span style={{ width: `${(strength.score + 1) * 20}%` }} /></div>
                <span className="strength-label">{tr(`strength.${strengthKey(strength.label)}` as StringKey)}</span>
              </div>
            </div>
          ) : null}
        </div>
        {onUse && value ? (
          <Button size="sm" variant="ghost" onClick={() => onUse(value)}><Plus size={14} aria-hidden="true" />{tr('gen.useNew')}</Button>
        ) : null}
        {error ? <p className="banner banner-error" role="alert">{error}</p> : null}

        <div className="card gen-opts">
          <div className="field">
            <label htmlFor="gen-size">{tr(kind === 'passphrase' ? 'gen.words' : 'gen.length', { n: size[kind] })}</label>
            <input id="gen-size" type="range" min={min} max={max} value={size[kind]}
              onChange={(e) => { const n = Number(e.target.value); setSize((s) => ({ ...s, [kind]: n })); }} />
          </div>
          {kind === 'password' ? (
            <>
              {toggle('gen.uppercase', uppercase, setUppercase)}
              {toggle('gen.digits', digits, setDigits)}
              {toggle('gen.symbols', symbols, setSymbols)}
              {toggle('gen.avoidAmbiguous', avoidAmbiguous, setAvoidAmbiguous)}
            </>
          ) : null}
          {kind === 'passphrase' ? (
            <>
              {toggle('gen.capitalize', uppercase, setUppercase)}
              {toggle('gen.addDigit', digits, setDigits)}
              <div className="field">
                <label htmlFor="gen-sep">{tr('gen.separator')}</label>
                <input id="gen-sep" className="input" maxLength={3} value={separator} onChange={(e) => setSeparator(e.target.value)} />
              </div>
            </>
          ) : null}
        </div>

        {history.length > 0 ? (
          <div className="card">
            <div className="card-title">{tr('gen.history')}</div>
            {history.map((h) => (
              <div className="row" key={h}>
                <span className="row-main row-value mono">{h}</span>
                <div className="row-actions"><CopyButton getValue={h} label={tr('gen.result')} /></div>
              </div>
            ))}
          </div>
        ) : null}
      </main>
    </div>
  );
}

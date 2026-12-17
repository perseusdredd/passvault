import { ArrowLeft, Download, Eye, EyeOff, FileKey, KeyRound, Printer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { call } from '../api';
import { Button, CopyButton } from '../components';
import { useI18n } from '../i18n';
import { buildEmergencyKit, EMERGENCY_KIT_FILENAME, isLockedError, maskSecretKey } from '../logic';

type Kit = { secretKey: string; accountId: string | null };

/** Warn, then download the Secret Key as a printable .txt or show it on screen
 *  (file downloads may not work in the desktop WebView). Never logs the key. */
export function EmergencyKit({ onBack, onLocked }: { onBack: () => void; onLocked: () => void }) {
  const { tr } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [kit, setKit] = useState<Kit | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [printText, setPrintText] = useState<string | null>(null);

  // print view: in the DOM only while the print dialog is up, then dropped
  useEffect(() => {
    if (printText === null) return;
    const done = () => setPrintText(null);
    window.addEventListener('afterprint', done);
    const t = window.setTimeout(() => { window.print(); }, 50); // after the portal has rendered
    return () => { window.clearTimeout(t); window.removeEventListener('afterprint', done); };
  }, [printText]);

  const load = async (): Promise<Kit | null> => {
    setBusy(true);
    setError(null);
    setDone(false);
    const r = await call('account.emergencyKit', {});
    setBusy(false);
    if (!r.ok) {
      if (isLockedError(r.error)) onLocked();
      else setError(r.error);
      return null;
    }
    if (!r.data.secretKey) { setError(tr('kit.unavailable')); return null; }
    return { secretKey: r.data.secretKey, accountId: r.data.accountId };
  };

  const download = async () => {
    const k = await load();
    if (!k) return;
    const text = buildEmergencyKit(k.secretKey, k.accountId, new Date().toISOString().slice(0, 10));
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = EMERGENCY_KIT_FILENAME;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    setDone(true);
  };

  const print = async () => {
    const k = await load();
    if (k) setPrintText(buildEmergencyKit(k.secretKey, k.accountId, new Date().toISOString().slice(0, 10)));
  };

  const show = async () => {
    const k = await load();
    if (k) { setKit(k); setRevealed(false); }
  };

  const label = tr('kit.keyLabel');
  return (
    <div className="screen">
      <header className="bar">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />{tr('common.back')}</Button>
        <h1 className="screen-title">{tr('kit.title')}</h1>
      </header>
      <main className="scroll">
        <div className="hero-icon" aria-hidden="true"><span><FileKey size={28} /></span></div>
        <p className="banner banner-warn" role="alert">{tr('kit.warning')}</p>
        {error ? <p className="banner banner-error" role="alert">{error}</p> : null}
        {done ? <p className="banner" role="status">{tr('kit.done')}</p> : null}
        <Button variant="primary" block disabled={busy} onClick={() => { void download(); }}><Download size={15} aria-hidden="true" />{tr('kit.download')}</Button>
        <Button block disabled={busy} onClick={() => { void print(); }}><Printer size={15} aria-hidden="true" />{tr('kit.print')}</Button>
        {printText !== null ? createPortal(<pre className="pv-print" aria-hidden="true">{printText}</pre>, document.body) : null}
        {kit ? (
          <div className="card">
            <div className="row">
              <div className="row-main">
                <div className="row-label" id="kit-key-label">{label}</div>
                <output className="row-value mono" aria-labelledby="kit-key-label">
                  {revealed ? kit.secretKey : maskSecretKey(kit.secretKey)}
                </output>
              </div>
              <div className="row-actions">
                <button type="button" className="icon-btn" onClick={() => setRevealed((v) => !v)} aria-pressed={revealed}
                  aria-label={revealed ? tr('pw.hide', { label }) : tr('pw.show', { label })}>
                  <span aria-hidden="true">{revealed ? <EyeOff size={16} /> : <Eye size={16} />}</span>
                </button>
                <CopyButton getValue={kit.secretKey} label={label} />
              </div>
            </div>
          </div>
        ) : (
          <>
            <p className="muted small">{tr('kit.showHint')}</p>
            <Button block disabled={busy} onClick={() => { void show(); }}><KeyRound size={15} aria-hidden="true" />{tr('kit.show')}</Button>
          </>
        )}
      </main>
    </div>
  );
}

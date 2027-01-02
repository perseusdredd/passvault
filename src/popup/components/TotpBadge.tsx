import { RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { call } from '../api';
import { CopyButton } from './CopyButton';
import { useT } from '../i18n';
import { formatTotp, ringOffset, secondsUntil, totpFraction, totpUrgent } from '../logic';

const R = 11;
const C = 2 * Math.PI * R;

/** Live TOTP code with a countdown ring. Refreshes each second; refetches on rollover. */
export function TotpBadge({ itemId, onLocked }: { itemId: string; onLocked?: () => void }) {
  const tr = useT();
  const [code, setCode] = useState<string | null>(null);
  const [left, setLeft] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [hotp, setHotp] = useState(false);
  const deadline = useRef(0);
  const fetching = useRef(false);

  useEffect(() => {
    let alive = true;

    const load = async () => {
      if (fetching.current) return;
      fetching.current = true;
      const r = await call('totp.now', { id: itemId });
      fetching.current = false;
      if (!alive) return;
      if (!r.ok) { setError(r.error); onLocked?.(); return; }
      if (r.data.code === null) { setCode(null); setError(tr('totp.none')); return; }
      setError(null);
      setCode(r.data.code);
      if (r.data.hotp) { setHotp(true); return; } // counter-based: nothing expires, so no countdown
      deadline.current = Date.now() + r.data.secondsLeft * 1000;
      setLeft(r.data.secondsLeft);
    };

    void load();
    const t = window.setInterval(() => {
      if (deadline.current === 0) return;
      const s = secondsUntil(deadline.current, Date.now());
      setLeft(s);
      if (s <= 0) void load();
    }, 1000);
    // reset the guard too: StrictMode (dev) remounts while the first fetch is still in flight
    return () => { alive = false; fetching.current = false; window.clearInterval(t); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId, onLocked]);

  if (error) return <span className="totp-error" role="status">{error}</span>;
  if (code === null) return <span className="totp-code mono" aria-busy="true">&middot;&middot;&middot; &middot;&middot;&middot;</span>;

  const next = async () => {
    const r = await call('totp.next', { id: itemId });
    if (!r.ok) { setError(r.error); onLocked?.(); return; }
    if (r.data.code !== null) setCode(r.data.code);
  };

  if (hotp) {
    return (
      <div className="totp">
        <span className="totp-code mono" role="status" aria-label={tr('totp.codeLabel', { code: code.split('').join(' ') })}>{formatTotp(code)}</span>
        <button type="button" className="icon-btn" aria-label={tr('totp.next')} title={tr('totp.next')} onClick={() => { void next(); }}><RefreshCw size={16} aria-hidden="true" /></button>
        <CopyButton label={tr('totp.copyLabel')} getValue={code} />
      </div>
    );
  }

  const frac = totpFraction(left);
  return (
    <div className="totp" data-urgent={totpUrgent(left) || undefined}>
      <span className="totp-code mono" aria-label={tr('totp.codeLabel', { code: code.split('').join(' ') })}>{formatTotp(code)}</span>
      <svg className="totp-ring" width="28" height="28" viewBox="0 0 28 28" role="img" aria-label={tr('totp.secondsLeft', { n: left })}>
        <circle cx="14" cy="14" r={R} className="ring-bg" />
        <circle cx="14" cy="14" r={R} className="ring-fg" strokeDasharray={C} strokeDashoffset={ringOffset(frac, R)} transform="rotate(-90 14 14)" />
        <text x="14" y="14" textAnchor="middle" dominantBaseline="central" className="ring-text">{left}</text>
      </svg>
      <CopyButton label={tr('totp.copyLabel')} getValue={code} />
    </div>
  );
}

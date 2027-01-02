import { useCallback, useEffect, useState } from 'react';
import { rpc } from '@/lib/rpc';
import type { Settings } from '@core/models/settings';
import { Button } from './Button';
import {
  errorMessage, formatLastSync, formatLinkKit, hasErrors, label, normalizeSyncInput, syncErrorText,
  validateSyncForm, type LinkKit, type StringKey, type SyncFormErrors,
} from '../logic';

interface SyncStatus { enabled: boolean; configured: boolean; lastSyncAt?: number; lastError?: string }
type Result = { kind: 'idle' } | { kind: 'ok'; msg: string } | { kind: 'error'; msg: string };

export function SyncSection({ locale }: { locale: Settings['locale'] }) {
  const L = (k: StringKey) => label(locale, k);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>({ kind: 'idle' });
  const [regUrl, setRegUrl] = useState('');
  const [regErr, setRegErr] = useState<SyncFormErrors>({});
  const [link, setLink] = useState({ serverUrl: '', accountId: '', token: '' });
  const [linkErr, setLinkErr] = useState<SyncFormErrors>({});
  // Held in memory only, shown once; cleared on dismiss. Never persisted or logged.
  const [kit, setKit] = useState<LinkKit | null>(null);
  const [copied, setCopied] = useState(false);
  // an email account manages sync itself; the manual server/token forms are only for self-hosting
  const [hasAccount, setHasAccount] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setStatus(await rpc('sync.status', {}));
      setHasAccount(!!(await rpc('account.info', {})).email);
    } catch (e) {
      setResult({ kind: 'error', msg: errorMessage(e) });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Run one request with the form locked; always refresh status afterwards. */
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setResult({ kind: 'idle' });
    try {
      await fn();
    } catch (e) {
      setResult({ kind: 'error', msg: `${L('syncFail')} ${errorMessage(e)}` });
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  const onRegister = () => {
    const errs = validateSyncForm('register', { serverUrl: regUrl });
    setRegErr(errs);
    if (hasErrors(errs)) return;
    void run(async () => {
      const serverUrl = regUrl.trim();
      const r = await rpc('sync.register', { serverUrl });
      if (r.ok && r.accountId && r.token) {
        setKit({ serverUrl, accountId: r.accountId, token: r.token });
        setCopied(false);
        setRegUrl('');
      } else {
        setResult({ kind: 'error', msg: `${L('syncFail')} ${syncErrorText(locale, r.error)}`.trim() });
      }
    });
  };

  const onLink = () => {
    const errs = validateSyncForm('link', link);
    setLinkErr(errs);
    if (hasErrors(errs)) return;
    void run(async () => {
      const r = await rpc('sync.link', normalizeSyncInput(link));
      if (r.ok) {
        setLink({ serverUrl: '', accountId: '', token: '' });
        setResult({ kind: 'ok', msg: L('linkDone') });
      } else {
        setResult({ kind: 'error', msg: `${L('syncFail')} ${syncErrorText(locale, r.error)}`.trim() });
      }
    });
  };

  const onNow = () =>
    void run(async () => {
      const r = await rpc('sync.now', {});
      setResult(r.ok ? { kind: 'ok', msg: L('syncDone') } : { kind: 'error', msg: `${L('syncFail')} ${syncErrorText(locale, r.error)}`.trim() });
    });

  const onDisable = () =>
    void run(async () => {
      await rpc('sync.disable', {});
      setResult({ kind: 'ok', msg: L('disabledDone') });
    });

  const onEnable = () =>
    void run(async () => {
      const { settings } = await rpc('settings.get', {});
      await rpc('settings.set', { patch: { sync: { ...settings.sync, enabled: true } } });
      const r = await rpc('sync.now', {});
      setResult(r.ok ? { kind: 'ok', msg: L('syncDone') } : { kind: 'error', msg: `${L('syncFail')} ${syncErrorText(locale, r.error)}`.trim() });
    });

  const onCopy = async () => {
    if (!kit) return;
    try {
      await navigator.clipboard.writeText(formatLinkKit(kit));
      setCopied(true);
      // Tell the worker a secret is on the clipboard so it gets cleared.
      void rpc('clipboard.copied', {}).catch(() => undefined);
    } catch (e) {
      setResult({ kind: 'error', msg: errorMessage(e) });
    }
  };

  const err = (k: 'urlInvalid' | 'required' | undefined) => (k ? L(k) : null);

  return (
    <fieldset className="pv-fieldset" disabled={busy} aria-busy={busy}>
      <div className="pv-statusbox" role="status">
        {status === null ? (
          <span>{L('loading')}</span>
        ) : (
          <>
            <span>
              {L('syncStatus')}: <b>{status.enabled ? L('syncOn') : L('syncOff')}</b>
              {' · '}
              {status.configured ? L('syncConfigured') : L('syncNotConfigured')}
            </span>
            <span>
              {L('lastSync')}: {formatLastSync(locale, status.lastSyncAt)}
            </span>
            {status.lastError && (
              <span className="pv-error">
                {L('lastError')}: {syncErrorText(locale, status.lastError)}
              </span>
            )}
          </>
        )}
        {busy && (
          <span className="pv-spinner-row">
            <span className="pv-spinner" aria-hidden="true" /> {L('working')}
          </span>
        )}
      </div>

      {result.kind !== 'idle' && (
        <p className={`pv-msg pv-${result.kind}`} role={result.kind === 'error' ? 'alert' : 'status'}>
          {result.msg}
        </p>
      )}

      {kit && (
        <div className="pv-kit" role="alert">
          <h3>{L('linkKit')}</h3>
          <p className="pv-warn">{L('linkKitWarn')}</p>
          <pre className="pv-kit-body">{formatLinkKit(kit)}</pre>
          <div className="pv-actions">
            <Button onClick={() => void onCopy()}>{copied ? L('copied') : L('copy')}</Button>
            <Button
              variant="primary"
              onClick={() => {
                setKit(null);
                setCopied(false);
              }}
            >
              {L('dismiss')}
            </Button>
          </div>
        </div>
      )}

      {!hasAccount && (
      <details>
      <summary className="pv-hint">{L('selfHosted')}</summary>
      <div className="pv-subform">
        <h3>{L('enableSync')}</h3>
        <label className="pv-row">
          <span>{L('serverUrl')}</span>
          <input
            type="url"
            inputMode="url"
            placeholder="https://"
            value={regUrl}
            aria-invalid={!!regErr.serverUrl}
            onChange={(e) => setRegUrl(e.target.value)}
          />
        </label>
        {regErr.serverUrl && <p className="pv-msg pv-error" role="alert">{err(regErr.serverUrl)}</p>}
        <div className="pv-actions">
          <Button variant="primary" onClick={onRegister}>{L('enableSync')}</Button>
        </div>
      </div>

      <div className="pv-subform">
        <h3>{L('linkDevice')}</h3>
        <label className="pv-row">
          <span>{L('serverUrl')}</span>
          <input
            type="url"
            inputMode="url"
            placeholder="https://"
            value={link.serverUrl}
            aria-invalid={!!linkErr.serverUrl}
            onChange={(e) => setLink({ ...link, serverUrl: e.target.value })}
          />
        </label>
        {linkErr.serverUrl && <p className="pv-msg pv-error" role="alert">{err(linkErr.serverUrl)}</p>}
        <label className="pv-row">
          <span>{L('accountId')}</span>
          <input
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={link.accountId}
            aria-invalid={!!linkErr.accountId}
            onChange={(e) => setLink({ ...link, accountId: e.target.value })}
          />
        </label>
        {linkErr.accountId && <p className="pv-msg pv-error" role="alert">{err(linkErr.accountId)}</p>}
        <label className="pv-row">
          <span>{L('token')}</span>
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={link.token}
            aria-invalid={!!linkErr.token}
            onChange={(e) => setLink({ ...link, token: e.target.value })}
          />
        </label>
        {linkErr.token && <p className="pv-msg pv-error" role="alert">{err(linkErr.token)}</p>}
        <div className="pv-actions">
          <Button variant="primary" onClick={onLink}>{L('linkBtn')}</Button>
        </div>
      </div>
      </details>
      )}

      <div className="pv-actions">
        <Button onClick={onNow} disabled={!status?.configured}>{L('syncNow')}</Button>
        {status?.configured && !status.enabled
          ? <Button variant="primary" onClick={onEnable}>{L('enableSync')}</Button>
          : <Button onClick={onDisable} disabled={!status?.configured}>{L('disableSync')}</Button>}
      </div>
    </fieldset>
  );
}

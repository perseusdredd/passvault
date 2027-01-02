import { useEffect, useState } from 'react';
import { rpc } from '@/lib/rpc';
import type { Settings } from '@core/models/settings';
import { Button } from './Button';
import { Select } from './Select';
import { label, type StringKey } from '../logic';

type Provider = Settings['aliasProvider'];

/** Provider picker + write-only API key. The key never comes back over RPC; only "configured". */
export function AliasSection({ locale, provider, onProvider }: {
  locale: Settings['locale'];
  provider: Provider;
  onProvider: (p: Provider) => void;
}) {
  const L = (k: StringKey) => label(locale, k);
  const [status, setStatus] = useState<{ configured: boolean; keyFor?: string } | null>(null);
  const configured = status?.keyFor ? status.keyFor === provider : !!status?.configured;
  const [unlocked, setUnlocked] = useState(true);
  const [key, setKey] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const refresh = async () => {
    const [st, vs] = await Promise.all([rpc('alias.status', {}).catch(() => null), rpc('vault.state', {}).catch(() => null)]);
    setStatus(st);
    setUnlocked(vs?.state === 'unlocked');
  };
  useEffect(() => { void refresh(); }, []);

  const save = async (value: string) => {
    setMsg(null);
    try {
      const r = await rpc('alias.setKey', { apiKey: value });
      setKey('');
      if (!r.ok) setMsg({ kind: 'error', text: L(r.error === 'locked' ? 'aliasLocked' : 'syncFail') });
      else setMsg({ kind: 'ok', text: L('saved') });
    } catch {
      setMsg({ kind: 'error', text: L('aliasLocked') });
    }
    await refresh();
  };

  return (
    <>
      <Select
        label={L('aliasProvider')}
        value={provider}
        options={[
          { value: 'none', label: L('aliasNone') },
          { value: 'simplelogin', label: 'SimpleLogin' },
          { value: 'addy', label: 'addy.io' },
        ]}
        onChange={onProvider}
      />
      {provider !== 'none' && (
        <form className="pv-row pv-stack" onSubmit={(e) => { e.preventDefault(); if (key.trim()) void save(key); }}>
          <span>{L('aliasKey')}</span>
          <input type="password" autoComplete="off" spellCheck={false} value={key}
            placeholder={configured ? '••••••••' : ''} onChange={(e) => setKey(e.target.value)} />
          <p className="pv-hint">{L(!unlocked ? 'aliasLocked' : configured ? 'aliasKeySaved' : 'aliasKeyMissing')}</p>
          <div className="pv-actions">
            <Button type="submit" variant="primary" disabled={!key.trim()}>{L('aliasSaveKey')}</Button>
            {configured && <Button onClick={() => void save('')}>{L('aliasClearKey')}</Button>}
          </div>
          {msg && <p className={`pv-msg pv-${msg.kind}`} role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</p>}
        </form>
      )}
      <p className="pv-hint">{L('aliasHint')}</p>
    </>
  );
}

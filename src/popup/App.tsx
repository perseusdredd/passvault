import { Suspense, useCallback, useEffect, useState } from 'react';
import { LOCKED_CHANNEL, type LockState } from '@/lib/rpc';
import { call } from './api';
import { Button } from './components';
import { LocaleProvider, useT } from './i18n';
import { Unlock } from './screens/Unlock';
import { VaultScreen } from './screens/Vault';
import { lazyNamed } from './lazy';

const Onboarding = lazyNamed(() => import('./screens/Onboarding'), 'Onboarding');

type Boot = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; state: LockState };

export function App() {
  return <LocaleProvider><AppInner /></LocaleProvider>;
}

function AppInner() {
  const tr = useT();
  const [boot, setBoot] = useState<Boot>({ status: 'loading' });

  const refresh = useCallback(async () => {
    const r = await call('vault.state', {});
    setBoot(r.ok ? { status: 'ready', state: r.data.state } : { status: 'error', message: r.error });
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  // Back in front (web app / desktop window): the vault may have auto-locked meanwhile; never keep showing the list.
  useEffect(() => {
    const recheck = () => { if (document.visibilityState !== 'hidden') read(); };
    const read = () => {
      void call('vault.state', {}).then((r) => {
        if (r.ok) setBoot((b) => (b.status === 'ready' && b.state === r.data.state ? b : { status: 'ready', state: r.data.state }));
      });
    };
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('focus', recheck);
    const locked = new BroadcastChannel(LOCKED_CHANNEL); // auto-lock, desktop tray "Lock", another window
    locked.onmessage = read;
    return () => {
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('focus', recheck);
      locked.close();
    };
  }, []);

  const onLocked = useCallback(() => { setBoot({ status: 'ready', state: 'locked' }); }, []);

  return (
    <div className="app">
      {boot.status === 'loading' ? <p className="empty" role="status">{tr('common.loading')}</p> : null}
      {boot.status === 'error' ? (
        <main className="screen center">
          <p className="banner banner-error" role="alert">{boot.message}</p>
          <Button onClick={() => { setBoot({ status: 'loading' }); void refresh(); }}>{tr('common.retry')}</Button>
        </main>
      ) : null}
      {/* Lazy screens (Onboarding, vault sub-screens) load from the package in a few ms: no spinner flash. */}
      <Suspense fallback={null}>
        {boot.status === 'ready' && boot.state === 'uninitialized' ? <Onboarding onDone={() => { void refresh(); }} /> : null}
        {boot.status === 'ready' && boot.state === 'locked' ? <Unlock onUnlocked={() => { void refresh(); }} /> : null}
        {boot.status === 'ready' && boot.state === 'unlocked' ? <VaultScreen onLocked={onLocked} /> : null}
      </Suspense>
    </div>
  );
}

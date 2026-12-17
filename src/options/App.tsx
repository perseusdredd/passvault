import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { BUILD, formatBuild } from '@/lib/build';
import { currentRuntime } from '@/lib/runtime';
import { OPEN_SECTION_KEY } from '@/lib/openSettings';
import { AutostartToggle } from './components/AutostartToggle';
import { HotkeyField } from './components/HotkeyField';
import { ArrowDownUp, AtSign, UserRound, Palette, RefreshCw, Shield, Tag, Vault as VaultIcon, WandSparkles } from 'lucide-react';
import logo from '@/assets/logo.png';
import { rpc } from '@/lib/rpc';
import { useLocale, type Locale } from '@/lib/i18n';
import type { Settings } from '@core/models/settings';
import type { Vault } from '@core/models/item';
import { Button, NumberField, Section, Select, Toggle } from './components';
import { SyncSection } from './components/SyncSection';
import { AccountSection } from './components/AccountSection';
import { ChangePasswordForm } from './components/ChangePasswordForm';
import { ImportExportSection } from './components/ImportExportSection';
import { AliasSection } from './components/AliasSection';
import { TagsSection } from './components/TagsSection';
import {
  diff, errorMessage, formReducer, initialFormState, isEmptyPatch, label,
  formatMinutes, formatSeconds, validateSync, type FormAction, type StringKey,
} from './logic';

/** Import/export are wired internally via rpc + @core/portability. */
export type AppProps = Record<string, never>;

type Status = { kind: 'idle' } | { kind: 'ok'; msg: string } | { kind: 'error'; msg: string };

export function App(_props: AppProps) {
  const [state, dispatch] = useReducer(formReducer, initialFormState);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [vaults, setVaults] = useState<Vault[] | null>(null);
  const [accountRev, setAccountRev] = useState(0);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const persisted = useRef<Settings | null>(null);
  const s = state.settings;
  const { locale, setLocale } = useLocale();
  const L = (k: StringKey) => label(locale, k);
  const runtime = currentRuntime();
  // "İçe aktar" in the empty vault opens Settings here (#import in the extension, a one-shot flag on desktop/web)
  const [jumpToImport, setJumpToImport] = useState(() => {
    const want = location.hash === '#import' || sessionStorage.getItem(OPEN_SECTION_KEY) === 'import';
    sessionStorage.removeItem(OPEN_SECTION_KEY);
    return want;
  });
  useEffect(() => {
    if (!jumpToImport || !state.loaded) return;
    // sections above (sync, account) fill in asynchronously: scroll once they have settled
    const t = window.setTimeout(() => { document.getElementById('import')?.scrollIntoView({ block: 'start' }); setJumpToImport(false); }, 300);
    return () => window.clearTimeout(t);
  }, [jumpToImport, state.loaded]);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const { settings } = await rpc('settings.get', {});
      dispatch({ type: 'load', settings });
      persisted.current = settings;
    } catch (e) {
      setLoadError(errorMessage(e));
      return;
    }
    try {
      const res = await rpc('vaults.list', {});
      setVaults(Array.isArray(res.vaults) ? res.vaults : []); // locked vault returns an error envelope, not vaults
    } catch {
      setVaults([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Theme and language: reflect on <html> so CSS tokens switch.
  useEffect(() => {
    const el = document.documentElement;
    if (s.theme === 'system') el.removeAttribute('data-theme');
    else el.setAttribute('data-theme', s.theme);
    el.lang = locale;
  }, [s.theme, locale]);

  /** Apply a change locally, then persist the diff. Invalid sync config is not persisted. */
  const change = (action: FormAction) => {
    const next = formReducer(state, action).settings;
    const prev = persisted.current ?? state.settings;
    dispatch(action);
    const patch = diff(prev, next);
    if (isEmptyPatch(patch)) return;
    if (patch.sync && validateSync(patch.sync) !== null) return;
    void (async () => {
      try {
        await rpc('settings.set', { patch });
        persisted.current = { ...(persisted.current ?? next), ...patch } as Settings;
        setStatus({ kind: 'ok', msg: label(locale, 'saved') });
      } catch (e) {
        setStatus({ kind: 'error', msg: `${label(locale, 'saveError')} ${errorMessage(e)}` });
      }
    })();
  };

  if (loadError) {
    return (
      <main className="pv-page">
        <p className="pv-msg pv-error" role="alert">
          {L('loadError')} {loadError}
        </p>
        <Button variant="primary" onClick={() => void load()}>
          {L('retry')}
        </Button>
      </main>
    );
  }
  if (!state.loaded) {
    return (
      <main className="pv-page">
        <p>{L('loading')}</p>
      </main>
    );
  }

  return (
    <main className="pv-page">
      <header className="pv-header">
        <div className="pv-brand">
          <img src={logo} alt="" width={30} height={30} />
          <h1>{L('title')}</h1>
        </div>
        <span className={`pv-status pv-${status.kind}`} role="status" aria-live="polite">
          {status.kind === 'idle' ? '' : status.msg}
        </span>
      </header>

      <Section title={L('security')} icon={Shield}>
        <NumberField
          label={L('autoLock')}
          value={s.autoLockMinutes}
          onChange={(v) => change({ type: 'set', patch: { autoLockMinutes: v } })}
        />
        <p className="pv-hint">{formatMinutes(locale, s.autoLockMinutes)}</p>
        {runtime === 'extension' ? (
          <Toggle
            label={L('lockOnClose')}
            checked={s.lockOnBrowserClose}
            onChange={(v) => change({ type: 'set', patch: { lockOnBrowserClose: v } })}
          />
        ) : null}
        {runtime === 'desktop' ? <AutostartToggle label={L('autostart')} hint={L('autostartHint')} /> : null}
        {runtime === 'desktop' ? (
          <HotkeyField text={{ label: L('hotkey'), hint: L('hotkeyHint'), save: L('hotkeySave'), saved: L('hotkeySaved'), invalid: L('hotkeyInvalid'), taken: L('hotkeyTaken') }} />
        ) : null}
        <NumberField
          label={L('clipboard')}
          value={s.clipboardClearSeconds}
          onChange={(v) => change({ type: 'set', patch: { clipboardClearSeconds: v } })}
        />
        <p className="pv-hint">{formatSeconds(locale, s.clipboardClearSeconds)}</p>
        <ChangePasswordForm locale={locale} />
      </Section>

      <Section title={L('appearance')} icon={Palette}>
        <Select
          label={L('theme')}
          value={s.theme}
          options={[
            { value: 'system', label: L('themeSystem') },
            { value: 'light', label: L('themeLight') },
            { value: 'dark', label: L('themeDark') },
          ]}
          onChange={(v) => change({ type: 'set', patch: { theme: v } })}
        />
        <Select
          label={L('locale')}
          value={locale}
          options={[
            { value: 'tr', label: 'Türkçe' },
            { value: 'en', label: 'English' },
          ]}
          onChange={(v: Locale) => {
            setLocale(v); // persists via settings.set, updates the whole page live
            if (persisted.current) persisted.current = { ...persisted.current, locale: v };
            dispatch({ type: 'set', patch: { locale: v } });
          }}
        />
        <p className="pv-hint">{L('languageHint')}</p>
      </Section>

      {runtime === 'extension' ? <Section title={L('autofill')} icon={WandSparkles}>
        <Toggle
          label={L('submit')}
          checked={s.autofillSubmit}
          onChange={(v) => change({ type: 'set', patch: { autofillSubmit: v } })}
        />
        <Toggle
          label={L('inlineMenu')}
          checked={s.inlineMenu}
          onChange={(v) => change({ type: 'set', patch: { inlineMenu: v } })}
        />
        <label className="pv-row pv-stack">
          <span>{L('neverFill')}</span>
          <textarea rows={4} spellCheck={false} placeholder="example.com"
            key={s.neverFillSites.join('\n')} defaultValue={s.neverFillSites.join('\n')}
            onBlur={(e) => change({ type: 'set', patch: { neverFillSites: e.target.value.split('\n').map((x) => x.trim()).filter(Boolean) } })} />
        </label>
        <p className="pv-hint">{L('neverFillHint')}</p>
      </Section> : null}

      {/* the web app's CSP (connect-src 'self') blocks the alias providers */}
      {runtime !== 'web' ? <Section title={L('alias')} icon={AtSign}>
        <AliasSection locale={locale} provider={s.aliasProvider}
          onProvider={(v) => change({ type: 'set', patch: { aliasProvider: v } })} />
      </Section> : null}

      <Section title={L('vaults')} icon={VaultIcon}>
        {vaults === null ? (
          <p>{L('loading')}</p>
        ) : vaults.length === 0 ? (
          <p className="pv-hint">{L('noVaults')}</p>
        ) : (
          <ul className="pv-list">
            {vaults.map((v) => (
              <li key={v.id}>
                <span className="pv-dot" style={v.color ? { background: v.color } : undefined} />
                {v.name}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={L('tags')} icon={Tag}>
        <TagsSection locale={locale} />
      </Section>

      <Section title={L('account')} icon={UserRound}>
        <AccountSection locale={locale} onLinked={() => setAccountRev((n) => n + 1)} />
      </Section>

      <Section title={L('sync')} icon={RefreshCw}>
        <SyncSection key={accountRev} locale={locale} />
        <NumberField
          label={L('poll')}
          min={15}
          value={s.sync.pollSeconds}
          onChange={(v) => change({ type: 'setSync', patch: { pollSeconds: v } })}
        />
      </Section>

      <Section title={L('importExport')} icon={ArrowDownUp} id="import">
        <ImportExportSection locale={locale} />
      </Section>
      <p className="pv-hint pv-build">{L('build')}: {formatBuild(BUILD)}</p>
    </main>
  );
}

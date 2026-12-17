import { useEffect, useState } from 'react';
import { Toggle } from './Toggle';

type Invoke = (cmd: string, args?: object) => Promise<unknown>;
const invoke = (): Invoke | undefined =>
  (globalThis as unknown as { __TAURI_INTERNALS__?: { invoke: Invoke } }).__TAURI_INTERNALS__?.invoke;

/** Desktop app only: "start with Windows" (Rust writes/removes the per-user Run value). Hidden elsewhere. */
export function AutostartToggle({ label, hint }: { label: string; hint: string }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void invoke()?.('autostart_get').then((v) => setOn(v === true), () => setOn(null));
  }, []);
  if (!invoke() || on === null) return null;
  const change = async (v: boolean) => {
    setBusy(true);
    try {
      await invoke()!('autostart_set', { on: v });
      setOn(v);
    } catch { /* registry refused: keep the old state */ }
    setBusy(false);
  };
  return (
    <>
      <Toggle label={label} checked={on} disabled={busy} onChange={(v) => { void change(v); }} />
      <p className="pv-hint">{hint}</p>
    </>
  );
}

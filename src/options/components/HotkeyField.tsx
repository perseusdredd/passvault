import { useState } from 'react';
import { DEFAULT_HOTKEY, formatHotkey, HOTKEY_KEY, normalizeHotkey } from '@/lib/hotkey';
import { Button } from './Button';

type Invoke = (cmd: string, args?: object) => Promise<unknown>;
const invoke = (): Invoke | undefined =>
  (globalThis as unknown as { __TAURI_INTERNALS__?: { invoke: Invoke } }).__TAURI_INTERNALS__?.invoke;

export interface HotkeyText { label: string; hint: string; save: string; saved: string; invalid: string; taken: string }

/** Desktop app only: the show/hide hotkey, registered by Rust and remembered on this device. */
export function HotkeyField({ text }: { text: HotkeyText }) {
  const current = localStorage.getItem(HOTKEY_KEY) ?? DEFAULT_HOTKEY;
  const [value, setValue] = useState(formatHotkey(current));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (!invoke()) return null;
  const save = async () => {
    const accel = normalizeHotkey(value);
    if (!accel) return setMsg({ ok: false, text: text.invalid });
    try {
      await invoke()!('set_hotkey', { accel });
      localStorage.setItem(HOTKEY_KEY, accel);
      setValue(formatHotkey(accel));
      setMsg({ ok: true, text: text.saved });
    } catch {
      // the old one was dropped first: put it back so the app keeps a working hotkey if it had one
      void invoke()!('set_hotkey', { accel: current }).catch(() => {});
      setMsg({ ok: false, text: text.taken });
    }
  };
  return (
    <div className="pv-row">
      <label htmlFor="pv-hotkey">{text.label}</label>
      <div className="pv-actions">
        <input id="pv-hotkey" value={value} spellCheck={false} autoComplete="off" onChange={(e) => setValue(e.target.value)} />
        <Button onClick={() => { void save(); }}>{text.save}</Button>
      </div>
      <p className="pv-hint">{text.hint}</p>
      {msg ? <p className={`pv-msg pv-${msg.ok ? 'success' : 'error'}`} role="status">{msg.text}</p> : null}
    </div>
  );
}

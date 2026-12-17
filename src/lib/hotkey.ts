/** Desktop show/hide hotkey: stored per device, registered by Rust (set_hotkey). */
export const HOTKEY_KEY = 'pv:hotkey';
export const DEFAULT_HOTKEY = 'ctrl+shift+space';

const MODS: Record<string, string> = { ctrl: 'ctrl', control: 'ctrl', alt: 'alt', shift: 'shift', win: 'super', super: 'super', meta: 'super', cmd: 'super' };
const ORDER = ['ctrl', 'alt', 'shift', 'super'];

/**
 * "Ctrl + Alt + P" -> "ctrl+alt+p"; null when invalid. Needs Ctrl, Alt or Win (Shift alone would
 * steal typing) and exactly one key: a letter, a digit, F1-F24 or Space.
 */
export function normalizeHotkey(raw: string): string | null {
  const parts = raw.split('+').map((p) => p.trim().toLowerCase()).filter(Boolean);
  const mods = new Set<string>();
  let key: string | null = null;
  for (const p of parts) {
    const m = MODS[p];
    if (m) { mods.add(m); continue; }
    if (key !== null || !/^([a-z0-9]|f([1-9]|1[0-9]|2[0-4])|space)$/.test(p)) return null;
    key = p;
  }
  if (!key || !(mods.has('ctrl') || mods.has('alt') || mods.has('super'))) return null;
  return [...ORDER.filter((m) => mods.has(m)), key].join('+');
}

/** "ctrl+shift+space" -> "Ctrl+Shift+Space" for display. */
export function formatHotkey(accel: string): string {
  return accel.split('+').map((p) => (p === 'super' ? 'Win' : p.length === 1 ? p.toUpperCase() : p[0]!.toUpperCase() + p.slice(1))).join('+');
}

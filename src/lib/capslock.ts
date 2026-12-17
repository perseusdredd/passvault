import { useEffect, useState } from 'react';

/** Caps Lock state carried by a keyboard/mouse event; null when the event cannot tell. */
export function capsLockOn(e: { getModifierState?: (key: string) => boolean }): boolean | null {
  return typeof e.getModifierState === 'function' ? e.getModifierState('CapsLock') : null;
}

/** Tracks Caps Lock from the page's key and mouse events (unknown = off until the first one). */
export function useCapsLock(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const f = (e: KeyboardEvent | MouseEvent) => { const v = capsLockOn(e); if (v !== null) setOn(v); };
    const types = ['keydown', 'keyup', 'mousedown'] as const;
    for (const t of types) window.addEventListener(t, f);
    return () => { for (const t of types) window.removeEventListener(t, f); };
  }, []);
  return on;
}

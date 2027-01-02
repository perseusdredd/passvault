import type { FrameContext } from '@/lib/rpc';

/** Detect whether we run in a cross-origin frame. Same-origin when no window exists. */
export function detectFrameContext(origin: string): FrameContext {
  try {
    if (typeof window === 'undefined' || window.top === window) return { crossOrigin: false };
    let top: string | undefined;
    try { top = window.top?.location.origin; } catch { /* cross-origin: access throws */ }
    if (!top) {
      const anc = (window.location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
      if (anc && anc.length > 0) top = anc[anc.length - 1];
    }
    if (!top) return { crossOrigin: true };
    return top !== origin ? { crossOrigin: true, topOrigin: top } : { crossOrigin: false };
  } catch {
    return { crossOrigin: true };
  }
}

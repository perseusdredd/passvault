/**
 * Pure field-visibility decision (L3/L6). The DOM adapter in detect.ts gathers
 * a VisibilityProbe; this function decides, so it can be unit-tested without a DOM.
 */

export type CoverResult = 'self' | 'covered' | 'unknown';

export interface VisibilityProbe {
  /** getBoundingClientRect() */
  rect: { left: number; top: number; width: number; height: number };
  /** window.scrollX / scrollY */
  scrollX: number;
  scrollY: number;
  /** computed opacity (also pass the product over ancestors if known) */
  opacity: number;
  display: string;
  visibility: string;
  /** computed `clip` / `clip-path` strings */
  clip?: string;
  clipPath?: string;
  /** elementFromPoint at the center: 'unknown' when the point is outside the viewport */
  cover: CoverResult;
}

export const MIN_FIELD_WIDTH = 10;
export const MIN_FIELD_HEIGHT = 10;
export const MIN_OPACITY = 0.1;

function isClipped(clip?: string, clipPath?: string): boolean {
  const c = (clip ?? '').replace(/\s+/g, '');
  if (/^rect\(0(px)?,0(px)?,0(px)?,0(px)?\)$/.test(c)) return true;
  const p = (clipPath ?? '').replace(/\s+/g, '');
  if (/^inset\((50|[5-9]\d|100)%/.test(p)) return true; // inset >= 50% hides it
  if (/^circle\(0(px|%)?[,)]/.test(p)) return true;
  return false;
}

export function decideVisible(p: VisibilityProbe): boolean {
  if (p.display === 'none' || p.visibility === 'hidden' || p.visibility === 'collapse') return false;
  if (!(p.opacity >= MIN_OPACITY)) return false; // also rejects NaN
  const { left, top, width, height } = p.rect;
  if (!(width >= MIN_FIELD_WIDTH) || !(height >= MIN_FIELD_HEIGHT)) return false; // 1x1 / tiny
  // Off-screen in DOCUMENT coordinates: below the fold is fine, left:-9999px is not.
  if (left + p.scrollX + width <= 0 || top + p.scrollY + height <= 0) return false;
  if (isClipped(p.clip, p.clipPath)) return false;
  if (p.cover === 'covered') return false;
  return true;
}

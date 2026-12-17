import { describe, expect, it } from 'vitest';
import { decideVisible, type VisibilityProbe } from './visibility';

const base: VisibilityProbe = {
  rect: { left: 100, top: 100, width: 200, height: 30 },
  scrollX: 0, scrollY: 0, opacity: 1,
  display: 'block', visibility: 'visible', cover: 'self',
};
const v = (o: Partial<VisibilityProbe>) => decideVisible({ ...base, ...o });

describe('decideVisible', () => {
  it('accepts a normal field', () => expect(v({})).toBe(true));
  it('unknown cover (below fold) is accepted', () => expect(v({ cover: 'unknown' })).toBe(true));
  it('rejects display none / visibility hidden', () => {
    expect(v({ display: 'none' })).toBe(false);
    expect(v({ visibility: 'hidden' })).toBe(false);
  });
  it('rejects opacity 0 and NaN', () => {
    expect(v({ opacity: 0 })).toBe(false);
    expect(v({ opacity: Number.NaN })).toBe(false);
  });
  it('rejects 1x1 and tiny fields', () => {
    expect(v({ rect: { left: 5, top: 5, width: 1, height: 1 } })).toBe(false);
    expect(v({ rect: { left: 5, top: 5, width: 200, height: 4 } })).toBe(false);
  });
  it('rejects off-screen left:-9999px but accepts below the fold', () => {
    expect(v({ rect: { left: -9999, top: 10, width: 200, height: 30 } })).toBe(false);
    expect(v({ rect: { left: 10, top: 5000, width: 200, height: 30 } })).toBe(true);
  });
  it('scroll offset counts toward document position', () => {
    expect(v({ rect: { left: -300, top: 10, width: 200, height: 30 }, scrollX: 400 })).toBe(true);
  });
  it('rejects clipped', () => {
    expect(v({ clip: 'rect(0px, 0px, 0px, 0px)' })).toBe(false);
    expect(v({ clipPath: 'inset(100%)' })).toBe(false);
    expect(v({ clipPath: 'none' })).toBe(true);
  });
  it('rejects covered by another element', () => expect(v({ cover: 'covered' })).toBe(false));
});

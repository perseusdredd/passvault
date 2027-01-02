/**
 * Tiny i18n core (TR/EN). Each UI area declares its own dictionary and calls
 * makeT(dict) to get a typed t(key, locale). Locale comes from settings.locale.
 * Kept dependency-free; the React hook is only imported by UI code.
 */
import { useEffect, useState } from 'react';
import { applyLook } from '@/lib/look';
import { rpc } from '@/lib/rpc';

export type Locale = 'tr' | 'en';
export const LOCALES: Locale[] = ['tr', 'en'];
export const DEFAULT_LOCALE: Locale = 'tr';

/** One entry per string: both languages. */
export type Dict = Record<string, { tr: string; en: string }>;

/** Build a translator bound to a dictionary. Falls back to the key, then EN. */
export function makeT<D extends Dict>(dict: D) {
  return (key: keyof D & string, locale: Locale): string => {
    const entry = dict[key];
    if (!entry) return key;
    return entry[locale] ?? entry.en ?? key;
  };
}

/** Interpolate {name} placeholders. */
export function fmt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? `{${k}}`));
}

export function normalizeLocale(x: unknown): Locale {
  return x === 'en' ? 'en' : 'tr';
}

/**
 * React hook: reads settings.locale once, exposes { locale, setLocale }.
 * setLocale persists via settings.set. Safe if the background is unavailable.
 */
export function useLocale(): { locale: Locale; setLocale: (l: Locale) => void; ready: boolean } {
  const [locale, setLocaleState] = useState<Locale>(DEFAULT_LOCALE);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let alive = true;
    rpc('settings.get', {})
      .then((r) => { if (alive && r?.settings) { setLocaleState(normalizeLocale(r.settings.locale)); applyLook(r.settings); } })
      .catch(() => { /* keep default */ })
      .finally(() => { if (alive) setReady(true); });
    return () => { alive = false; };
  }, []);
  const setLocale = (l: Locale) => {
    setLocaleState(l);
    void rpc('settings.set', { patch: { locale: l } }).catch(() => { /* best effort */ });
  };
  return { locale, setLocale, ready };
}

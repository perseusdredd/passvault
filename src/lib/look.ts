/** Theme and language on <html>, for every page of the app. Kept in localStorage too, so the next start paints right at once. */
import type { Settings } from '@core/models/settings';

const KEY = 'pv:look';

export function applyLook(s: Pick<Settings, 'theme' | 'locale'>): void {
  set(s.theme, s.locale);
  try { localStorage.setItem(KEY, JSON.stringify([s.theme, s.locale])); } catch { /* only the first paint of the next start */ }
}

export function applyLastLook(): void {
  try {
    const [theme, locale] = JSON.parse(localStorage.getItem(KEY) ?? 'null') as [Settings['theme'], Settings['locale']];
    set(theme, locale);
  } catch { /* first start */ }
}

function set(theme: string, locale: string): void {
  const el = document.documentElement;
  if (theme === 'light' || theme === 'dark') el.setAttribute('data-theme', theme);
  else el.removeAttribute('data-theme');
  el.lang = locale === 'en' ? 'en' : 'tr';
}

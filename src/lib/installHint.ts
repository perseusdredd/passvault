/** Web app on an iPhone/iPad in Safari that is not on the home screen yet (iOS has no install prompt). */
export function shouldShowInstallHint(ua: string, standalone: boolean, touchPoints: number, dismissed: boolean): boolean {
  if (standalone || dismissed) return false;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1); // iPadOS reports a Mac
  // other iOS browsers (CriOS, FxiOS, EdgiOS) cannot add web apps the same way: Safari only
  return ios && /Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
}

export const INSTALL_HINT_KEY = 'pv:install-hint-dismissed';

export const updateText = (lang: string) =>
  lang.toLowerCase().startsWith('tr') ? { text: 'Yeni sürüm hazır.', reload: 'Yenile' } : { text: 'A new version is ready.', reload: 'Reload' };

export const installHintText = (lang: string) =>
  lang.toLowerCase().startsWith('tr')
    ? { text: 'Uygulama gibi kullanmak için: Paylaş düğmesi, sonra "Ana Ekrana Ekle".', close: 'Kapat' }
    : { text: 'To use it like an app: tap Share, then "Add to Home Screen".', close: 'Close' };

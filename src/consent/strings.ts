import { makeT, type Dict } from '@/lib/i18n';

/** Passkey consent window strings (TR/EN). Rendered via textContent only. */
export const DICT = {
  titleCreate: { tr: 'Yeni geçiş anahtarı oluştur', en: 'Create a new passkey' },
  titleGet: { tr: 'Geçiş anahtarıyla giriş yap', en: 'Sign in with a passkey' },
  requestFrom: { tr: 'İstek {host} adresinden geliyor', en: 'Request comes from {host}' },
  embeddedIn: { tr: 'Bu sayfa {site} içine gömülü.', en: 'This page is embedded in {site}.' },
  embedded: { tr: 'Bu sayfa başka bir sitenin içine gömülü.', en: 'This page is embedded in another site.' },
  chooseAccount: { tr: 'Hangi hesapla?', en: 'Which account?' },
  account: { tr: 'Hesap: {account}', en: 'Account: {account}' },
  passwordPlaceholder: { tr: 'Ana parola', en: 'Master password' },
  passwordLabel: { tr: 'Doğrulama için ana parolanı gir', en: 'Enter your master password to verify' },
  approve: { tr: 'Onayla', en: 'Approve' },
  lockedLabel: { tr: 'PassVault kilitli: açmak için ana parolanı gir', en: 'PassVault is locked: enter your master password to unlock' },
  unlockApprove: { tr: 'Kasayı aç ve onayla', en: 'Unlock and approve' },
  lockedHint: { tr: 'Bu sitede geçiş anahtarın yoksa sonra tarayıcının kendi penceresi açılır.', en: 'If you have no passkey for this site, the browser\'s own prompt opens next.' },
  deny: { tr: 'Reddet', en: 'Deny' },
  passwordOptionalLabel: { tr: 'Ana parola (isteğe bağlı, kullanıcı doğrulaması için)', en: 'Master password (optional, for user verification)' },
  stepUpHint: {
    tr: 'Biyometrik/ek doğrulama isteyen siteler için ana parolanı gir; aksi halde istek reddedilebilir.',
    en: 'Sites that require biometric/step-up verification need your master password; otherwise the request may be declined.',
  },
  invalidRequest: { tr: 'Geçersiz istek.', en: 'Invalid request.' },
  notFound: { tr: 'İstek bulunamadı veya süresi doldu.', en: 'Request not found or expired.' },
  noBackground: { tr: 'Arka plana ulaşılamadı.', en: 'Could not reach the background.' },
} as const satisfies Dict;

export type ConsentKey = keyof typeof DICT;
export const t = makeT(DICT);

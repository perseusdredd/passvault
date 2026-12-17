import jsQR from 'jsqr';
import { parseOtpauth } from './index';
import { isMigrationUri, otpauthUri, parseMigrationUri } from './migration';

export type OtpQrError = 'noQr' | 'notOtpauth' | 'manyOtp';

/**
 * Decode a QR code from RGBA pixels into otpauth:// URIs: one for a normal 2FA QR, one per account for a
 * Google Authenticator export (otpauth-migration://). Throws Error 'noQr' or 'notOtpauth'.
 */
export function otpauthListFromImageData(data: Uint8ClampedArray, width: number, height: number): string[] {
  const qr = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' });
  if (!qr) throw new Error('noQr' satisfies OtpQrError);
  const text = qr.data.trim();
  try {
    if (isMigrationUri(text)) {
      const list = parseMigrationUri(text).map(otpauthUri);
      if (list.length) return list;
    } else if (/^otpauth:\/\//i.test(text)) {
      parseOtpauth(text);
      return [text];
    }
  } catch {
    // fall through
  }
  throw new Error('notOtpauth' satisfies OtpQrError);
}

/** Single-account form for the editor's TOTP field. Throws 'manyOtp' when the QR holds several accounts. */
export function otpauthFromImageData(data: Uint8ClampedArray, width: number, height: number): string {
  const list = otpauthListFromImageData(data, width, height);
  if (list.length > 1) throw new Error('manyOtp' satisfies OtpQrError);
  return list[0]!;
}

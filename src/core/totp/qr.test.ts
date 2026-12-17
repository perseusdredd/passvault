import QRCode from 'qrcode';
import { describe, expect, it } from 'vitest';
import { otpauthFromImageData, otpauthListFromImageData } from './qr';

/** Render text as a QR into RGBA pixels (black on white, 4-module quiet zone). */
function qrPixels(text: string, scale = 4): { data: Uint8ClampedArray; width: number; height: number } {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = modules.size;
  const size = (n + 8) * scale;
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const mx = Math.floor(x / scale) - 4;
      const my = Math.floor(y / scale) - 4;
      if (mx >= 0 && my >= 0 && mx < n && my < n && modules.get(my, mx)) {
        const i = (y * size + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = 0;
      }
    }
  }
  return { data, width: size, height: size };
}

describe('otpauthFromImageData', () => {
  it('returns the otpauth URI from a QR image', () => {
    const uri = 'otpauth://totp/GitHub:alice?secret=JBSWY3DPEHPK3PXP&issuer=GitHub';
    const { data, width, height } = qrPixels(uri);
    expect(otpauthFromImageData(data, width, height)).toBe(uri);
  });

  it('rejects an image without a QR code', () => {
    const data = new Uint8ClampedArray(100 * 100 * 4).fill(255);
    expect(() => otpauthFromImageData(data, 100, 100)).toThrow('noQr');
  });

  it('rejects a QR that is not an otpauth link', () => {
    const { data, width, height } = qrPixels('https://example.com');
    expect(() => otpauthFromImageData(data, width, height)).toThrow('notOtpauth');
  });

  it('rejects a malformed otpauth QR', () => {
    const { data, width, height } = qrPixels('otpauth://totp/x?issuer=NoSecret');
    expect(() => otpauthFromImageData(data, width, height)).toThrow('notOtpauth');
  });
});

// Google Authenticator export with 2 accounts (GitHub:alice, Zoom bob@x.com)
const GA_EXPORT = 'otpauth-migration://offline?data=CjIKFDEyMzQ1Njc4OTAxMjM0NTY3ODkwEgxHaXRIdWI6YWxpY2UaBkdpdEh1YiABKAEwAgojCgphYmNkZWZnaGlqEglib2JAeC5jb20aBFpvb20gASgBMAIQARgBIAAoBw%3D%3D';

describe('otpauthListFromImageData', () => {
  it('expands a Google Authenticator export QR into one otpauth URI per account', () => {
    const { data, width, height } = qrPixels(GA_EXPORT, 3);
    const list = otpauthListFromImageData(data, width, height);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatch(/^otpauth:\/\/totp\/GitHub%3Aalice\?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=GitHub/);
    expect(list[1]).toContain('issuer=Zoom');
    // the editor's single-account form refuses it with a pointer to the import
    expect(() => otpauthFromImageData(data, width, height)).toThrow('manyOtp');
  });

  it('returns a normal 2FA QR as a one-element list', () => {
    const uri = 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP';
    const { data, width, height } = qrPixels(uri);
    expect(otpauthListFromImageData(data, width, height)).toEqual([uri]);
  });
});

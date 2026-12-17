import { otpauthListFromImageData } from '@core/totp/qr';

const MAX_SIDE = 2000;

/** Decode an image file (picked or pasted) to the otpauth:// URIs in its QR. Throws 'noQr' | 'notOtpauth'. */
export async function otpauthListFromImageFile(file: Blob): Promise<string[]> {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('noQr'); }
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k));
  const h = Math.max(1, Math.round(bmp.height * k));
  const ctx = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d');
  if (!ctx) throw new Error('noQr');
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return otpauthListFromImageData(ctx.getImageData(0, 0, w, h).data, w, h);
}

/** Single account for the editor. Throws 'noQr' | 'notOtpauth' | 'manyOtp'. */
export async function otpauthFromImageFile(file: Blob): Promise<string> {
  const list = await otpauthListFromImageFile(file);
  if (list.length > 1) throw new Error('manyOtp');
  return list[0]!;
}

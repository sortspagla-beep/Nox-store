// Support for every common image format in the admin uploaders.
//
// PNG / JPEG / WEBP / GIF upload as the original file (up to 20 MB).
// Other formats (BMP, SVG, AVIF, ICO, TIFF, HEIC/HEIF, JFIF, ...) are
// decoded by the browser and converted to PNG (transparency preserved)
// or JPEG via canvas before upload, because Telegram sendPhoto and most
// browsers cannot display them directly. A format the current browser
// cannot decode (e.g. HEIC/TIFF in Chrome) produces a clear error.

import { MAX_IMAGE_UPLOAD_BYTES } from './api';

export const IMAGE_ACCEPT =
  'image/*,.png,.jpg,.jpeg,.jfif,.pjpeg,.pjp,.webp,.gif,.bmp,.dib,.svg,.avif,.heic,.heif,.tif,.tiff,.ico,.cur,.apng';

const IMAGE_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'jfif', 'pjpeg', 'pjp', 'webp', 'gif', 'bmp', 'dib',
  'svg', 'avif', 'heic', 'heif', 'tif', 'tiff', 'ico', 'cur', 'apng',
]);

// Formats stored as-is. Everything else is converted to PNG/JPEG first.
const PASSTHROUGH: Record<string, { mime: string; ext: string }> = {
  'image/png': { mime: 'image/png', ext: 'png' },
  'image/jpeg': { mime: 'image/jpeg', ext: 'jpg' },
  'image/jpg': { mime: 'image/jpeg', ext: 'jpg' },
  'image/pjpeg': { mime: 'image/jpeg', ext: 'jpg' },
  'image/webp': { mime: 'image/webp', ext: 'webp' },
  'image/gif': { mime: 'image/gif', ext: 'gif' },
  'image/apng': { mime: 'image/png', ext: 'png' },
};

const EXT_TO_PASSTHROUGH: Record<string, { mime: string; ext: string }> = {
  png: PASSTHROUGH['image/png'],
  apng: PASSTHROUGH['image/apng'],
  jpg: PASSTHROUGH['image/jpeg'],
  jpeg: PASSTHROUGH['image/jpeg'],
  jfif: PASSTHROUGH['image/jpeg'],
  pjpeg: PASSTHROUGH['image/jpeg'],
  pjp: PASSTHROUGH['image/jpeg'],
  webp: PASSTHROUGH['image/webp'],
  gif: PASSTHROUGH['image/gif'],
};

export function fileExtension(name: string): string {
  const match = name.toLowerCase().match(/\.([a-z0-9]+)$/);
  return match ? match[1] : '';
}

/** True for any image file, including ones with an empty/generic MIME type. */
export function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return IMAGE_EXTENSIONS.has(fileExtension(file.name));
}

function cleanBaseName(name: string): string {
  return name.replace(/\.[^.]+$/, '') || 'image';
}

interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

async function decodeWithImageElement(file: File): Promise<DecodedImage> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode-failed'));
      el.src = objectUrl;
    });
    let width = img.naturalWidth;
    let height = img.naturalHeight;
    // SVGs without intrinsic size report 0 or a tiny default in some
    // browsers; fall back to the viewBox so they rasterize sharply.
    if ((!width || !height || width <= 300) && fileExtension(file.name) === 'svg') {
      const text = await file.text().catch(() => '');
      const viewBox = text.match(/viewBox\s*=\s*["']\s*[\d.]+\s+[\d.]+\s+([\d.]+)\s+([\d.]+)/i);
      const attrW = text.match(/\bwidth\s*=\s*["']([\d.]+)/i);
      const attrH = text.match(/\bheight\s*=\s*["']([\d.]+)/i);
      const vbW = viewBox ? Number(viewBox[1]) : attrW ? Number(attrW[1]) : 0;
      const vbH = viewBox ? Number(viewBox[2]) : attrH ? Number(attrH[1]) : 0;
      if (vbW > 0 && vbH > 0) {
        const scale = Math.min(2048 / Math.max(vbW, vbH), 8);
        width = Math.max(1, Math.round(vbW * Math.max(scale, 1)));
        height = Math.max(1, Math.round(vbH * Math.max(scale, 1)));
        if (Math.max(width, height) < 512) {
          const up = 512 / Math.max(width, height);
          width = Math.round(width * up);
          height = Math.round(height * up);
        }
      }
    }
    if (!width || !height) throw new Error('decode-failed');
    return {
      source: img,
      width,
      height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

async function decodeImage(file: File): Promise<DecodedImage> {
  // createImageBitmap handles BMP/AVIF/ICO and (where the OS/browser
  // supports it) HEIC/HEIF/TIFF. SVG needs the <img> path for sizing.
  const ext = fileExtension(file.name);
  if (ext !== 'svg' && typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      if (bitmap.width > 0 && bitmap.height > 0) {
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => bitmap.close(),
        };
      }
      bitmap.close();
    } catch {
      // Fall through to the <img> decoder.
    }
  }
  return decodeWithImageElement(file);
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mime: string,
  quality?: number
): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, mime, quality));
}

async function convertToUploadable(file: File): Promise<File> {
  const ext = fileExtension(file.name);
  const formatLabel = (ext || file.type.replace('image/', '') || 'image').toUpperCase();
  let decoded: DecodedImage;
  try {
    decoded = await decodeImage(file);
  } catch {
    throw new Error(
      `This browser cannot open ${formatLabel} images. Convert it to JPG or PNG first, then upload.`
    );
  }

  try {
    // Formats that commonly carry transparency keep it via PNG.
    const preferPng = ['svg', 'ico', 'cur', 'png', 'apng', 'gif', 'webp', 'avif'].includes(ext)
      || file.type === 'image/svg+xml'
      || file.type === 'image/x-icon'
      || file.type === 'image/vnd.microsoft.icon';
    let maxDim = 2048;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      let { width, height } = decoded;
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.max(1, Math.round(width * ratio));
        height = Math.max(1, Math.round(height * ratio));
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not process this image in the browser.');
      ctx.drawImage(decoded.source, 0, 0, width, height);

      const mime = preferPng && attempt < 2 ? 'image/png' : 'image/jpeg';
      const blob = await canvasToBlob(canvas, mime, 0.92);
      if (!blob) throw new Error('Could not process this image in the browser.');
      if (blob.size <= MAX_IMAGE_UPLOAD_BYTES) {
        const outExt = mime === 'image/png' ? 'png' : 'jpg';
        return new File([blob], `${cleanBaseName(file.name)}.${outExt}`, { type: mime });
      }
      maxDim = Math.round(maxDim / 2);
    }
    throw new Error('Image size exceeds the 20 MB limit.');
  } finally {
    decoded.cleanup();
  }
}

/**
 * Return a file ready for uploadImageToBackend: original bytes for
 * PNG/JPEG/WEBP/GIF up to 20 MB, a PNG/JPEG conversion for every other
 * image format (and for oversized PNG/JPEG/WEBP, which get resized).
 */
export async function prepareImageFile(file: File): Promise<File> {
  const ext = fileExtension(file.name);
  const passthrough = PASSTHROUGH[file.type] || EXT_TO_PASSTHROUGH[ext];
  if (passthrough) {
    if (file.size <= MAX_IMAGE_UPLOAD_BYTES) {
      // Normalize odd MIME types (jfif/pjpeg/empty) so the server sees a
      // standard data-URL type; bytes are untouched.
      if (file.type === passthrough.mime) return file;
      return new File([file], `${cleanBaseName(file.name)}.${passthrough.ext}`, {
        type: passthrough.mime,
      });
    }
    if (passthrough.mime === 'image/gif') {
      throw new Error('GIF size exceeds the 20 MB limit. Use a smaller GIF.');
    }
    // Oversized PNG/JPEG/WEBP: resize/convert until it fits.
    return convertToUploadable(file);
  }
  return convertToUploadable(file);
}

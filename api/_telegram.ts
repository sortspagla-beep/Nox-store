import { createPublicKey, verify as cryptoVerify } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

// Shared helpers for the Telegram-backed image upload / photo proxy routes.
// The bot token is read from server-side env only and is never returned to
// clients, embedded in URLs we hand out, or logged.

export const FIREBASE_PROJECT_ID = 'nox-2-a3244';
export const ADMIN_EMAIL = 'sortspagla@gmail.com';
// Telegram Bot API: sendDocument accepts up to 50 MB, but getFile (used by
// the /api/photo proxy to serve the image back) only downloads up to 20 MB,
// so 20 MB is the real end-to-end ceiling.
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
// Vercel serverless request bodies are capped at ~4.5 MB, so large images
// arrive in chunks of at most 3 MB (see api/admin/upload-image.ts).
export const MAX_CHUNK_BYTES = 3 * 1024 * 1024;
// sendPhoto is limited to 10 MB and recompresses; above the old 3.5 MB
// threshold we store the original bytes via sendDocument instead.
export const SEND_PHOTO_MAX_BYTES = 3.5 * 1024 * 1024;
export const PHOTO_FILE_ID_RE = /^[A-Za-z0-9_-]+$/;

const SECURETOKEN_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

export function getTelegramBotToken(): string {
  return (process.env.TELEGRAM_BOT_TOKEN || '').trim();
}

export function getTelegramChannelId(): string {
  return (process.env.TELEGRAM_CHANNEL_ID || '').trim();
}

export function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: Record<string, unknown>
): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(JSON.stringify(body));
}

export interface DetectedImageFormat {
  ext: string;
  mime: string;
  // True when Telegram sendPhoto can store it; everything else must go
  // through sendDocument so the original bytes survive.
  photoSafe: boolean;
}

export function detectImageFormat(buf: Buffer): DetectedImageFormat | null {
  if (!buf || buf.length < 4) return null;
  const ascii = (start: number, length: number) =>
    buf.subarray(start, start + length).toString('latin1');
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: 'png', mime: 'image/png', photoSafe: true };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg', photoSafe: true };
  }
  if (
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return { ext: 'gif', mime: 'image/gif', photoSafe: true };
  }
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { ext: 'webp', mime: 'image/webp', photoSafe: true };
  }
  // BMP / DIB
  if (buf[0] === 0x42 && buf[1] === 0x4d) {
    return { ext: 'bmp', mime: 'image/bmp', photoSafe: false };
  }
  // TIFF (little- and big-endian, incl. BigTIFF)
  if (
    (buf[0] === 0x49 && buf[1] === 0x49 && (buf[2] === 0x2a || buf[2] === 0x2b) && buf[3] === 0x00) ||
    (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && (buf[3] === 0x2a || buf[3] === 0x2b))
  ) {
    return { ext: 'tiff', mime: 'image/tiff', photoSafe: false };
  }
  // ICO / CUR
  if (buf[0] === 0x00 && buf[1] === 0x00 && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00) {
    return buf[2] === 0x01
      ? { ext: 'ico', mime: 'image/x-icon', photoSafe: false }
      : { ext: 'cur', mime: 'image/x-icon', photoSafe: false };
  }
  // ISO-BMFF family: AVIF, HEIC/HEIF, JPEG XL (ftyp box brands)
  if (buf.length >= 12 && ascii(4, 4) === 'ftyp') {
    const brand = ascii(8, 4);
    if (brand === 'avif' || brand === 'avis') {
      return { ext: 'avif', mime: 'image/avif', photoSafe: false };
    }
    if (
      ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'mif2', 'msf1', 'miaf'].includes(brand)
    ) {
      return { ext: 'heic', mime: 'image/heic', photoSafe: false };
    }
    if (brand === 'jxl ') {
      return { ext: 'jxl', mime: 'image/jxl', photoSafe: false };
    }
  }
  // JPEG XL codestream
  if (buf[0] === 0xff && buf[1] === 0x0a) {
    return { ext: 'jxl', mime: 'image/jxl', photoSafe: false };
  }
  // SVG (XML text; may start with BOM / xml declaration / comment / doctype)
  {
    const head = buf
      .subarray(0, Math.min(buf.length, 4096))
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .trimStart()
      .toLowerCase();
    if (
      head.startsWith('<svg') ||
      ((head.startsWith('<?xml') || head.startsWith('<!--') || head.startsWith('<!doctype')) &&
        head.includes('<svg'))
    ) {
      return { ext: 'svg', mime: 'image/svg+xml', photoSafe: false };
    }
  }
  return null;
}

interface TelegramPhotoSize {
  file_id?: string;
  file_size?: number;
  width?: number;
  height?: number;
}

/**
 * Upload image bytes to the configured Telegram channel via sendPhoto and
 * return the file_id of the largest stored photo size.
 */
export async function uploadPhotoToTelegram(
  imageBuffer: Buffer,
  format: { ext: string; mime: string },
  name: string
): Promise<string> {
  const token = getTelegramBotToken();
  const channelId = getTelegramChannelId();
  if (!token || !channelId) {
    throw new Error('TELEGRAM_NOT_CONFIGURED');
  }

  const safeName = name.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60) || 'nox_asset';
  const form = new FormData();
  form.append('chat_id', channelId);
  form.append(
    'photo',
    new Blob([new Uint8Array(imageBuffer)], { type: format.mime }),
    `${safeName}.${format.ext}`
  );
  form.append('caption', `Nox Studio Store upload: ${safeName}`);

  const upstream = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(25000),
  });
  const payload = (await upstream.json().catch(() => null)) as {
    ok?: boolean;
    description?: string;
    result?: { photo?: TelegramPhotoSize[] };
  } | null;

  const photos = Array.isArray(payload?.result?.photo) ? payload.result.photo : [];
  const largest = photos.reduce<TelegramPhotoSize | null>((best, photo) => {
    if (!photo?.file_id) return best;
    if (!best) return photo;
    return (photo.file_size || 0) >= (best.file_size || 0) ? photo : best;
  }, null);

  if (!upstream.ok || !payload?.ok || !largest?.file_id) {
    throw new Error('TELEGRAM_UPLOAD_FAILED');
  }
  if (!PHOTO_FILE_ID_RE.test(largest.file_id)) {
    throw new Error('TELEGRAM_UPLOAD_FAILED');
  }
  return largest.file_id;
}


/**
 * Upload arbitrary bytes to the Telegram channel via sendDocument
 * (50 MB limit, original bytes preserved) and return file/message ids.
 */
export async function uploadDocumentToTelegram(
  buffer: Buffer,
  filename: string,
  mime: string,
  caption: string
): Promise<{ fileId: string; messageId: number | null }> {
  const token = getTelegramBotToken();
  const channelId = getTelegramChannelId();
  if (!token || !channelId) throw new Error('TELEGRAM_NOT_CONFIGURED');

  const form = new FormData();
  form.append('chat_id', channelId);
  form.append(
    'document',
    new Blob([new Uint8Array(buffer)], { type: mime }),
    filename
  );
  form.append('caption', caption.slice(0, 1000));

  const upstream = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(60000),
  });
  const payload = (await upstream.json().catch(() => null)) as {
    ok?: boolean;
    result?: { message_id?: number; document?: { file_id?: string } };
  } | null;
  const fileId = payload?.result?.document?.file_id;
  if (!upstream.ok || !payload?.ok || !fileId || !PHOTO_FILE_ID_RE.test(fileId)) {
    throw new Error('TELEGRAM_UPLOAD_FAILED');
  }
  return {
    fileId,
    messageId:
      typeof payload.result?.message_id === 'number' ? payload.result.message_id : null,
  };
}

/**
 * Store a finished image in the channel and return its file_id.
 * Small images keep the historical sendPhoto behaviour; larger ones use
 * sendDocument so the original file (up to 20 MB) is preserved.
 */
export async function uploadImageToTelegram(
  imageBuffer: Buffer,
  format: { ext: string; mime: string; photoSafe?: boolean },
  name: string
): Promise<string> {
  const safeName = name.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60) || 'nox_asset';
  if (format.photoSafe !== false && imageBuffer.length <= SEND_PHOTO_MAX_BYTES) {
    return uploadPhotoToTelegram(imageBuffer, format, safeName);
  }
  const { fileId } = await uploadDocumentToTelegram(
    imageBuffer,
    `${safeName}.${format.ext}`,
    format.mime,
    `Nox Studio Store upload: ${safeName}`
  );
  return fileId;
}

/** Download a Telegram file by file_id, refusing anything over maxBytes. */
export async function downloadTelegramFileById(
  fileId: string,
  maxBytes: number
): Promise<Buffer> {
  const filePath = await getTelegramFilePath(fileId);
  if (!filePath) throw new Error('TELEGRAM_FILE_NOT_FOUND');
  const upstream = await fetchTelegramFile(filePath);
  if (!upstream || !upstream.ok || !upstream.body) {
    await upstream?.body?.cancel().catch(() => {});
    throw new Error('TELEGRAM_FILE_NOT_FOUND');
  }
  const declared = Number(upstream.headers.get('content-length') || 0);
  if (declared > maxBytes) {
    await upstream.body.cancel().catch(() => {});
    throw new Error('TELEGRAM_FILE_TOO_LARGE');
  }
  const buffer = Buffer.from(await upstream.arrayBuffer());
  if (buffer.length > maxBytes) throw new Error('TELEGRAM_FILE_TOO_LARGE');
  return buffer;
}

/** Best-effort removal of a temporary chunk message from the channel. */
export async function deleteTelegramMessage(messageId: number): Promise<void> {
  const token = getTelegramBotToken();
  const channelId = getTelegramChannelId();
  if (!token || !channelId || !Number.isInteger(messageId)) return;
  await fetch(`https://api.telegram.org/bot${token}/deleteMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: channelId, message_id: messageId }),
    signal: AbortSignal.timeout(10000),
  }).catch(() => {});
}

/**
 * Resolve a Telegram file_id to a downloadable file_path via getFile.
 * The returned path is only ever used server-side.
 */
export async function getTelegramFilePath(fileId: string): Promise<string | null> {
  const token = getTelegramBotToken();
  if (!token) return null;
  const upstream = await fetch(
    `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`,
    { signal: AbortSignal.timeout(15000) }
  );
  const payload = (await upstream.json().catch(() => null)) as {
    ok?: boolean;
    result?: { file_path?: string };
  } | null;
  if (!upstream.ok || !payload?.ok || !payload.result?.file_path) return null;
  return payload.result.file_path;
}

export async function fetchTelegramFile(filePath: string): Promise<Response | null> {
  const token = getTelegramBotToken();
  if (!token) return null;
  // file_path comes from Telegram's getFile response; keep it inside the
  // file download namespace and never expose this URL to clients.
  const safePath = filePath.replace(/^\/+/, '');
  if (!safePath || safePath.includes('..')) return null;
  return fetch(`https://api.telegram.org/file/bot${token}/${safePath}`, {
    signal: AbortSignal.timeout(25000),
  });
}

// ---- Firebase ID token verification (RS256 against Google JWKS) ----

interface Jwk {
  kid?: string;
  kty?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

let jwksCache: { keys: Jwk[]; expiresAt: number } | null = null;

async function fetchSecureTokenJwks(): Promise<Jwk[]> {
  if (jwksCache && Date.now() < jwksCache.expiresAt) {
    return jwksCache.keys;
  }
  const res = await fetch(SECURETOKEN_JWKS_URL, {
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error('JWKS_FETCH_FAILED');
  const data = (await res.json()) as { keys?: Jwk[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  let maxAgeSeconds = 3600;
  const cacheControl = res.headers.get('cache-control') || '';
  const match = cacheControl.match(/max-age=(\d+)/);
  if (match) maxAgeSeconds = Math.min(86400, Math.max(60, Number(match[1])));
  jwksCache = { keys, expiresAt: Date.now() + maxAgeSeconds * 1000 };
  return keys;
}

function base64UrlToJson(part: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Verify a Firebase ID token for this project and require the admin email.
 * Returns true only for a valid, unexpired token belonging to the admin.
 */
export async function verifyAdminIdToken(idToken: string): Promise<boolean> {
  try {
    const parts = idToken.split('.');
    if (parts.length !== 3) return false;
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = base64UrlToJson(encodedHeader);
    const payload = base64UrlToJson(encodedPayload);
    if (!header || !payload) return false;
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') return false;

    const nowSeconds = Math.floor(Date.now() / 1000);
    if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) return false;
    if (payload.aud !== FIREBASE_PROJECT_ID) return false;
    if (typeof payload.exp !== 'number' || payload.exp <= nowSeconds) return false;
    if (typeof payload.iat !== 'number' || payload.iat > nowSeconds + 300) return false;
    if (typeof payload.sub !== 'string' || !payload.sub) return false;
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (email !== ADMIN_EMAIL || payload.email_verified !== true) return false;

    const keys = await fetchSecureTokenJwks();
    const jwk = keys.find((key) => key.kid === header.kid && key.kty === 'RSA');
    if (!jwk || !jwk.n || !jwk.e) return false;

    const publicKey = createPublicKey({
      key: { kty: 'RSA', n: jwk.n, e: jwk.e },
      format: 'jwk',
    });
    const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, 'utf8');
    const signature = Buffer.from(encodedSignature, 'base64url');
    return cryptoVerify('RSA-SHA256', signingInput, publicKey, signature);
  } catch {
    return false;
  }
}

export function getBearerToken(req: IncomingMessage): string {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

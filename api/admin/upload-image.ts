import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  MAX_IMAGE_BYTES,
  detectImageFormat,
  getBearerToken,
  getTelegramBotToken,
  getTelegramChannelId,
  sendJson,
  uploadPhotoToTelegram,
  verifyAdminIdToken,
} from '../_telegram.ts';

// POST /api/admin/upload-image
// Body: { imageBase64: string (data URL or raw base64), name?: string }
// Auth: Authorization: Bearer <Firebase ID token of the admin>
// Uploads the image to the Telegram channel and returns a same-origin
// /api/photo/<file_id> URL. The bot token never leaves the server.

// 3.5 MB image -> ~4.7 MB base64 + JSON overhead.
const MAX_BODY_BYTES = 5.5 * 1024 * 1024;
const ALLOWED_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('BODY_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  if ((req.method || 'GET').toUpperCase() !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  const secFetchSite = req.headers['sec-fetch-site'];
  if (secFetchSite === 'cross-site') {
    sendJson(res, 403, { error: 'Cross-site upload requests are blocked.' });
    return;
  }

  const idToken = getBearerToken(req);
  if (!idToken || !(await verifyAdminIdToken(idToken))) {
    sendJson(res, 401, { error: 'Admin sign-in required to upload images.' });
    return;
  }

  if (!getTelegramBotToken() || !getTelegramChannelId()) {
    sendJson(res, 500, {
      error:
        'Telegram upload is not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID in the server environment.',
    });
    return;
  }

  let body: { imageBase64?: unknown; name?: unknown };
  try {
    const rawBody = await readBody(req);
    body = JSON.parse(rawBody.toString('utf8')) as typeof body;
  } catch (err) {
    if ((err as Error)?.message === 'BODY_TOO_LARGE') {
      sendJson(res, 413, { error: 'Image size exceeds the 3.5 MB limit.' });
      return;
    }
    sendJson(res, 400, { error: 'Invalid JSON request body.' });
    return;
  }

  const rawImage = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  const name =
    typeof body.name === 'string'
      ? body.name.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60)
      : 'nox_asset';

  const dataUrlMatch = rawImage.match(/^data:([^;]+);base64,/i);
  if (dataUrlMatch && !ALLOWED_MIMES.includes(dataUrlMatch[1].trim().toLowerCase())) {
    sendJson(res, 400, {
      error: 'Invalid image payload. Allowed formats: PNG, JPEG, WEBP, GIF.',
    });
    return;
  }

  const base64Clean = rawImage.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  if (!base64Clean || !/^[A-Za-z0-9+/=]+$/.test(base64Clean)) {
    sendJson(res, 400, {
      error: 'Invalid image payload. Allowed formats: PNG, JPEG, WEBP, GIF.',
    });
    return;
  }

  const imageBuffer = Buffer.from(base64Clean, 'base64');
  if (imageBuffer.length > MAX_IMAGE_BYTES) {
    sendJson(res, 413, { error: 'Image size exceeds the 3.5 MB limit.' });
    return;
  }

  const format = detectImageFormat(imageBuffer);
  if (!format || !ALLOWED_MIMES.includes(format.mime)) {
    sendJson(res, 400, {
      error: 'Unsupported or corrupted image file. Use PNG, JPEG, WEBP, or GIF.',
    });
    return;
  }

  try {
    const fileId = await uploadPhotoToTelegram(imageBuffer, format, name || 'nox_asset');
    sendJson(res, 200, { url: `/api/photo/${fileId}`, storage: 'telegram' });
  } catch {
    sendJson(res, 502, { error: 'Telegram upload failed. Please try again.' });
  }
}

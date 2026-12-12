import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import {
  MAX_CHUNK_BYTES,
  MAX_IMAGE_BYTES,
  PHOTO_FILE_ID_RE,
  deleteTelegramMessage,
  detectImageFormat,
  downloadTelegramFileById,
  getBearerToken,
  getTelegramBotToken,
  getTelegramChannelId,
  sendJson,
  uploadDocumentToTelegram,
  uploadImageToTelegram,
  verifyAdminIdToken,
} from '../_telegram.ts';

// POST /api/admin/upload-image
// Auth: Authorization: Bearer <Firebase ID token of the admin>
//
// Images up to 20 MB are supported. Vercel serverless request bodies are
// capped at ~4.5 MB, so the client uploads large files in <=3 MB chunks:
//
//   1. Chunk:    POST with header `x-upload-mode: chunk` and the raw chunk
//                bytes as the body. The chunk is parked in the Telegram
//                channel as a document; returns { fileId, messageId }.
//                This keeps the flow stateless — chunks can land on
//                different serverless instances.
//   2. Finalize: POST JSON { chunks: [{ fileId, messageId }], name,
//                totalSize }. The server downloads the chunks from
//                Telegram, reassembles and validates the image, stores
//                the finished image in the channel (sendPhoto for
//                <=3.5 MB, sendDocument above that), deletes the chunk
//                messages, and returns { url: /api/photo/<file_id> }.
//
// Legacy single-request mode (small images, unchanged):
//   POST JSON { imageBase64: string, name?: string }
//
// The bot token never leaves the server.

export const config = { maxDuration: 60 };

// Legacy base64 mode: ~3.5 MB image -> ~4.7 MB base64 + JSON overhead.
const MAX_JSON_BODY_BYTES = 5.5 * 1024 * 1024;
const MAX_CHUNKS = Math.ceil(MAX_IMAGE_BYTES / MAX_CHUNK_BYTES) + 1;
const ALLOWED_MIMES = [
  'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp',
  'image/svg+xml', 'image/avif', 'image/heic', 'image/heif', 'image/tiff',
  'image/x-icon', 'image/vnd.microsoft.icon', 'image/jxl', 'image/apng',
];
const FORMAT_ERROR =
  'Unsupported or corrupted image file. All image formats are supported (PNG, JPG, WEBP, GIF, BMP, SVG, AVIF, HEIC, TIFF, ICO and more), max 20 MB.';
const LIMIT_ERROR = 'Image size exceeds the 20 MB limit.';

function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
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

function sanitizeName(raw: unknown): string {
  return typeof raw === 'string'
    ? raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60) || 'nox_asset'
    : 'nox_asset';
}

async function storeFinishedImage(
  res: ServerResponse,
  imageBuffer: Buffer,
  name: string
): Promise<void> {
  if (imageBuffer.length === 0) {
    sendJson(res, 400, { error: FORMAT_ERROR });
    return;
  }
  if (imageBuffer.length > MAX_IMAGE_BYTES) {
    sendJson(res, 413, { error: LIMIT_ERROR });
    return;
  }
  const format = detectImageFormat(imageBuffer);
  if (!format || !ALLOWED_MIMES.includes(format.mime)) {
    sendJson(res, 400, { error: FORMAT_ERROR });
    return;
  }
  try {
    const fileId = await uploadImageToTelegram(imageBuffer, format, name);
    sendJson(res, 200, { url: `/api/photo/${fileId}`, storage: 'telegram' });
  } catch {
    sendJson(res, 502, { error: 'Telegram upload failed. Please try again.' });
  }
}

async function handleChunk(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let chunk: Buffer;
  try {
    chunk = await readBody(req, MAX_CHUNK_BYTES);
  } catch (err) {
    if ((err as Error)?.message === 'BODY_TOO_LARGE') {
      sendJson(res, 413, { error: 'Upload chunk exceeds the 3 MB chunk limit.' });
      return;
    }
    sendJson(res, 400, { error: 'Could not read upload chunk.' });
    return;
  }
  if (chunk.length === 0) {
    sendJson(res, 400, { error: 'Upload chunk is empty.' });
    return;
  }
  try {
    const { fileId, messageId } = await uploadDocumentToTelegram(
      chunk,
      `nox_chunk_${randomUUID().replace(/-/g, '')}.bin`,
      'application/octet-stream',
      'Nox Studio Store temporary upload chunk (auto-deleted after assembly)'
    );
    sendJson(res, 200, { fileId, messageId, size: chunk.length });
  } catch {
    sendJson(res, 502, { error: 'Telegram chunk upload failed. Please try again.' });
  }
}

interface ChunkRef {
  fileId: string;
  messageId: number | null;
}

async function handleFinalize(
  res: ServerResponse,
  body: { chunks?: unknown; name?: unknown; totalSize?: unknown }
): Promise<void> {
  const rawChunks = Array.isArray(body.chunks) ? body.chunks : [];
  if (rawChunks.length === 0 || rawChunks.length > MAX_CHUNKS) {
    sendJson(res, 400, { error: 'Invalid upload chunks.' });
    return;
  }
  const chunks: ChunkRef[] = [];
  for (const raw of rawChunks) {
    const ref = raw as { fileId?: unknown; messageId?: unknown } | null;
    const fileId = typeof ref?.fileId === 'string' ? ref.fileId.trim() : '';
    if (!fileId || fileId.length > 256 || !PHOTO_FILE_ID_RE.test(fileId)) {
      sendJson(res, 400, { error: 'Invalid upload chunks.' });
      return;
    }
    chunks.push({
      fileId,
      messageId:
        typeof ref?.messageId === 'number' && Number.isInteger(ref.messageId)
          ? ref.messageId
          : null,
    });
  }

  const totalSize =
    typeof body.totalSize === 'number' && Number.isInteger(body.totalSize)
      ? body.totalSize
      : null;
  if (totalSize !== null && (totalSize <= 0 || totalSize > MAX_IMAGE_BYTES)) {
    sendJson(res, 413, { error: LIMIT_ERROR });
    return;
  }

  const parts: Buffer[] = [];
  let assembled = 0;
  try {
    for (const chunk of chunks) {
      const part = await downloadTelegramFileById(chunk.fileId, MAX_CHUNK_BYTES);
      assembled += part.length;
      if (assembled > MAX_IMAGE_BYTES) {
        sendJson(res, 413, { error: LIMIT_ERROR });
        return;
      }
      parts.push(part);
    }
  } catch (err) {
    if ((err as Error)?.message === 'TELEGRAM_FILE_TOO_LARGE') {
      sendJson(res, 413, { error: LIMIT_ERROR });
      return;
    }
    sendJson(res, 502, { error: 'Could not reassemble upload chunks. Please try again.' });
    return;
  }

  const imageBuffer = Buffer.concat(parts);
  if (totalSize !== null && imageBuffer.length !== totalSize) {
    sendJson(res, 400, { error: 'Upload was incomplete. Please try again.' });
    return;
  }

  await storeFinishedImage(res, imageBuffer, sanitizeName(body.name));

  // Clean up the parked chunk messages (best effort; the finished image is
  // a separate message and is not affected).
  await Promise.allSettled(
    chunks
      .filter((chunk) => chunk.messageId !== null)
      .map((chunk) => deleteTelegramMessage(chunk.messageId as number))
  );
}

async function handleLegacyBase64(
  res: ServerResponse,
  body: { imageBase64?: unknown; name?: unknown }
): Promise<void> {
  const rawImage = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';

  const dataUrlMatch = rawImage.match(/^data:([^;]+);base64,/i);
  if (dataUrlMatch && !ALLOWED_MIMES.includes(dataUrlMatch[1].trim().toLowerCase())) {
    sendJson(res, 400, { error: FORMAT_ERROR });
    return;
  }

  const base64Clean = rawImage.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  if (!base64Clean || !/^[A-Za-z0-9+/=]+$/.test(base64Clean)) {
    sendJson(res, 400, { error: FORMAT_ERROR });
    return;
  }

  const imageBuffer = Buffer.from(base64Clean, 'base64');
  await storeFinishedImage(res, imageBuffer, sanitizeName(body.name));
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

  if (req.headers['x-upload-mode'] === 'chunk') {
    await handleChunk(req, res);
    return;
  }

  let body: {
    imageBase64?: unknown;
    name?: unknown;
    chunks?: unknown;
    totalSize?: unknown;
  };
  try {
    const rawBody = await readBody(req, MAX_JSON_BODY_BYTES);
    body = JSON.parse(rawBody.toString('utf8')) as typeof body;
  } catch (err) {
    if ((err as Error)?.message === 'BODY_TOO_LARGE') {
      sendJson(res, 413, { error: LIMIT_ERROR });
      return;
    }
    sendJson(res, 400, { error: 'Invalid JSON request body.' });
    return;
  }

  if (Array.isArray(body.chunks)) {
    await handleFinalize(res, body);
    return;
  }
  await handleLegacyBase64(res, body);
}

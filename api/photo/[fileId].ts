import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import {
  PHOTO_FILE_ID_RE,
  fetchTelegramFile,
  getTelegramFilePath,
  sendJson,
} from '../_telegram.ts';

// GET /api/photo/<file_id>
// Public proxy for images stored in the Telegram channel. Resolves the
// file_id via getFile and streams the bytes; the bot token and the
// Telegram file URL are never exposed to clients.

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  apng: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  dib: 'image/bmp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  ico: 'image/x-icon',
  cur: 'image/x-icon',
  jxl: 'image/jxl',
};

function getFileId(req: IncomingMessage): string {
  const query = (req as { query?: Record<string, string | string[]> }).query;
  const fromQuery = query?.fileId;
  if (typeof fromQuery === 'string' && fromQuery.trim()) return fromQuery.trim();
  if (Array.isArray(fromQuery) && typeof fromQuery[0] === 'string') {
    return fromQuery[0].trim();
  }
  try {
    const parsed = new URL(req.url || '/', 'http://localhost');
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1] || '';
    return decodeURIComponent(last).trim();
  } catch {
    return '';
  }
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  const fileId = getFileId(req);
  if (!fileId || fileId.length > 256 || !PHOTO_FILE_ID_RE.test(fileId)) {
    sendJson(res, 400, { error: 'Invalid photo id.' });
    return;
  }

  try {
    const filePath = await getTelegramFilePath(fileId);
    if (!filePath) {
      sendJson(res, 404, { error: 'Photo not found.' });
      return;
    }

    const upstream = await fetchTelegramFile(filePath);
    if (!upstream || !upstream.ok || !upstream.body) {
      await upstream?.body?.cancel().catch(() => {});
      sendJson(res, 502, { error: 'Photo is unavailable right now.' });
      return;
    }

    const ext = (filePath.split('.').pop() || '').toLowerCase();
    const upstreamType = (upstream.headers.get('content-type') || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const contentType =
      MIME_BY_EXT[ext] ||
      (upstreamType.startsWith('image/') ? upstreamType : 'image/jpeg');

    res.statusCode = 200;
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (contentType === 'image/svg+xml') {
      // An SVG opened directly must not run scripts on this origin.
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    }
    // Telegram file_ids are immutable, so the bytes can be cached forever.
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    const contentLength = upstream.headers.get('content-length');
    if (contentLength && /^\d+$/.test(contentLength)) {
      res.setHeader('Content-Length', contentLength);
    }

    if (method === 'HEAD') {
      await upstream.body.cancel().catch(() => {});
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(
      upstream.body as unknown as NodeReadableStream
    );
    res.on('close', () => {
      if (!res.writableEnded) nodeStream.destroy();
    });
    nodeStream.on('error', () => {
      if (!res.headersSent) {
        sendJson(res, 502, { error: 'Photo stream interrupted.' });
      } else {
        res.end();
      }
    });
    nodeStream.pipe(res);
  } catch {
    if (!res.headersSent) {
      sendJson(res, 502, { error: 'Photo is unavailable right now.' });
    } else {
      res.end();
    }
  }
}

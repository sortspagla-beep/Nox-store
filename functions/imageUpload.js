const express = require('express');
const { createRateLimiter } = require('./middleware');

// Image uploads go to a Telegram channel (same bot/channel as Nox Mart).
// Stored images are referenced by same-origin /api/photo/<file_id> URLs and
// served through the public photo proxy below. The bot token is read from
// server-side secrets only and is never returned to clients or logged.

const PHOTO_FILE_ID_RE = /^[A-Za-z0-9_-]+$/;
const MAX_IMAGE_BYTES = 3.5 * 1024 * 1024;

/**
 * Inspect magic bytes to confirm actual image format (PNG, JPEG, WEBP, GIF).
 * @param {Buffer} buf
 * @returns {{ ext: string, mime: string } | null}
 */
function detectImageFormat(buf) {
  if (!buf || buf.length < 12) return null;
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
    return { ext: 'png', mime: 'image/png' };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return { ext: 'gif', mime: 'image/gif' };
  }
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

/**
 * Uploaded images already carry their final /api/photo/<file_id> URL, so
 * resolving is a passthrough kept for existing callers.
 * @param {string} raw
 * @returns {Promise<string>}
 */
async function resolveImageUrl(raw) {
  return String(raw || '').trim();
}

function cleanSecret(value) {
  return String(value || '').trim().replace(/^["']|["']$/g, '');
}

/**
 * @param {{ getTelegramBotToken: () => string, getTelegramChannelId: () => string }} deps
 */
function createImageUploadRouter({ getTelegramBotToken, getTelegramChannelId }) {
  const router = express.Router();
  const uploadLimiter = createRateLimiter('admin_upload', 30, 5 * 60 * 1000);
  const resolveLimiter = createRateLimiter('admin_resolve', 60, 5 * 60 * 1000);

  router.post('/resolve-image-url', resolveLimiter, async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ error: 'Image URL is required.' });
      return;
    }
    res.json({ url: await resolveImageUrl(rawUrl) });
  });

  router.post('/upload-image', uploadLimiter, async (req, res) => {
    try {
      const botToken = cleanSecret(
        typeof getTelegramBotToken === 'function' ? getTelegramBotToken() : ''
      );
      const channelId = cleanSecret(
        typeof getTelegramChannelId === 'function' ? getTelegramChannelId() : ''
      );
      if (!botToken || !channelId) {
        res.status(500).json({
          error:
            'Telegram upload is not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID secrets.',
        });
        return;
      }

      const rawImage = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64.trim() : '';
      const name = typeof req.body?.name === 'string'
        ? req.body.name.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60)
        : 'nox_asset';

      const base64Clean = rawImage.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
      if (!base64Clean || !/^[A-Za-z0-9+/=]+$/.test(base64Clean)) {
        res.status(400).json({ error: 'Invalid image payload. Allowed formats: PNG, JPEG, WEBP, GIF.' });
        return;
      }

      const imageBuffer = Buffer.from(base64Clean, 'base64');
      if (imageBuffer.length > MAX_IMAGE_BYTES) {
        res.status(413).json({ error: 'Image size exceeds 3.5 MB limit.' });
        return;
      }

      const format = detectImageFormat(imageBuffer);
      if (!format) {
        res.status(400).json({ error: 'Unsupported or corrupted image file. Use PNG, JPEG, WEBP, or GIF.' });
        return;
      }

      const safeName = name || 'nox_asset';
      const form = new FormData();
      form.append('chat_id', channelId);
      form.append(
        'photo',
        new Blob([new Uint8Array(imageBuffer)], { type: format.mime }),
        `${safeName}.${format.ext}`
      );
      form.append('caption', `Nox Studio Store upload: ${safeName}`);

      const upstream = await fetch(`https://api.telegram.org/bot${botToken}/sendPhoto`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(25000),
      });

      const payload = await upstream.json().catch(() => null);
      const photos = Array.isArray(payload?.result?.photo) ? payload.result.photo : [];
      const largest = photos.reduce((best, photo) => {
        if (!photo?.file_id) return best;
        if (!best) return photo;
        return (photo.file_size || 0) >= (best.file_size || 0) ? photo : best;
      }, null);

      if (!upstream.ok || !payload?.ok || !largest?.file_id || !PHOTO_FILE_ID_RE.test(largest.file_id)) {
        res.status(502).json({ error: 'Telegram upload failed. Please try again.' });
        return;
      }

      res.json({ url: `/api/photo/${largest.file_id}`, storage: 'telegram' });
    } catch (err) {
      console.error('Image upload error:', err?.message || err);
      res.status(500).json({ error: 'Image upload failed.' });
    }
  });

  return router;
}

const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/**
 * Public proxy: GET /photo/:fileId streams the Telegram-stored image.
 * Mount before admin auth. The bot token / Telegram file URL stay server-side.
 * @param {{ getTelegramBotToken: () => string }} deps
 */
function createPhotoProxyRouter({ getTelegramBotToken }) {
  const router = express.Router();

  router.get('/:fileId', async (req, res) => {
    try {
      const fileId = String(req.params.fileId || '').trim();
      if (!fileId || fileId.length > 256 || !PHOTO_FILE_ID_RE.test(fileId)) {
        res.status(400).json({ error: 'Invalid photo id.' });
        return;
      }

      const botToken = cleanSecret(
        typeof getTelegramBotToken === 'function' ? getTelegramBotToken() : ''
      );
      if (!botToken) {
        res.status(500).json({ error: 'Telegram photo proxy is not configured.' });
        return;
      }

      const metaResp = await fetch(
        `https://api.telegram.org/bot${botToken}/getFile?file_id=${encodeURIComponent(fileId)}`,
        { signal: AbortSignal.timeout(15000) }
      );
      const meta = await metaResp.json().catch(() => null);
      const filePath = meta?.result?.file_path;
      if (!metaResp.ok || !meta?.ok || !filePath || String(filePath).includes('..')) {
        res.status(404).json({ error: 'Photo not found.' });
        return;
      }

      const upstream = await fetch(
        `https://api.telegram.org/file/bot${botToken}/${String(filePath).replace(/^\/+/, '')}`,
        { signal: AbortSignal.timeout(25000) }
      );
      if (!upstream.ok || !upstream.body) {
        await upstream.body?.cancel().catch(() => {});
        res.status(502).json({ error: 'Photo is unavailable right now.' });
        return;
      }

      const ext = String(filePath).split('.').pop()?.toLowerCase() || '';
      const upstreamType = (upstream.headers.get('content-type') || '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      const contentType =
        MIME_BY_EXT[ext] || (upstreamType.startsWith('image/') ? upstreamType : 'image/jpeg');

      const buffer = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('Content-Length', String(buffer.length));
      res.status(200).send(buffer);
    } catch (err) {
      console.error('Photo proxy error:', err?.message || err);
      if (!res.headersSent) {
        res.status(502).json({ error: 'Photo is unavailable right now.' });
      } else {
        res.end();
      }
    }
  });

  return router;
}

module.exports = { createImageUploadRouter, createPhotoProxyRouter, resolveImageUrl };

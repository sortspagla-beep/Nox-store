const dns = require('dns').promises;
const net = require('net');
const express = require('express');
const { createRateLimiter } = require('./middleware');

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

function isValidHttpUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const u = new URL(raw.trim());
    if (u.username || u.password) return false;
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function isPrivateIpAddress(ip) {
  let clean = String(ip || '').trim().toLowerCase();
  if (clean.startsWith('::ffff:')) {
    clean = clean.slice('::ffff:'.length);
  }
  const version = net.isIP(clean);
  if (version === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true;
    if (/^fe[89ab][0-9a-f]/i.test(clean)) return true;
    if (clean.startsWith('ff')) return true;
    return false;
  }
  return true;
}

async function assertSafePublicHttpUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid image URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Invalid URL scheme: must use http:// or https://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Invalid URL: embedded credentials are not permitted.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Image host is not permitted.');
  }
  if (net.isIP(host)) {
    if (isPrivateIpAddress(host)) {
      throw new Error('Private IP addresses are not permitted.');
    }
    return parsed;
  }
  const records = await dns.lookup(host, { all: true });
  if (!records || records.length === 0 || records.some((r) => isPrivateIpAddress(r.address))) {
    throw new Error('Image host resolved to a restricted network address.');
  }
  return parsed;
}

function normalizeImageHttpProtocol(raw) {
  const trimmed = String(raw || '').trim();
  if (trimmed.startsWith('http://i.ibb.co/')) {
    return `https://${trimmed.slice('http://'.length)}`;
  }
  return trimmed;
}

function isImgbbViewerHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return (
    host === 'ibb.co' ||
    host === 'www.ibb.co' ||
    host === 'ibb.co.com' ||
    host === 'www.ibb.co.com'
  );
}

async function resolveImgbbDirectUrl(raw) {
  const trimmed = normalizeImageHttpProtocol(raw);
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }

  if (!isImgbbViewerHost(parsed.hostname) || !parsed.pathname || parsed.pathname === '/') {
    return trimmed;
  }

  try {
    let currentUrl = parsed.toString();
    let html = '';

    for (let hop = 0; hop < 3; hop += 1) {
      const safeUrl = await assertSafePublicHttpUrl(currentUrl);
      if (!isImgbbViewerHost(safeUrl.hostname)) {
        return trimmed;
      }
      const resp = await fetch(safeUrl.toString(), {
        redirect: 'manual',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; NoxStudioStore/1.0)',
          Accept: 'text/html',
        },
        signal: AbortSignal.timeout(8000),
      });

      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get('location');
        await resp.body?.cancel().catch(() => {});
        if (!location) return trimmed;
        currentUrl = new URL(location, safeUrl).toString();
        continue;
      }

      if (!resp.ok) {
        await resp.body?.cancel().catch(() => {});
        return trimmed;
      }

      const rawText = await resp.text();
      html = rawText.slice(0, 512 * 1024);
      break;
    }

    if (!html) return trimmed;
    const ogMatch =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) ||
      html.match(/<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/i);
    const candidate = ogMatch?.[1]?.trim();
    if (candidate && isValidHttpUrl(candidate)) {
      const safeCandidate = await assertSafePublicHttpUrl(candidate);
      return normalizeImageHttpProtocol(safeCandidate.toString());
    }
  } catch {
    // Fallback to original URL
  }
  return trimmed;
}

/**
 * @param {{ getImgbbApiKey: () => string }} deps
 */
function createImageUploadRouter({ getImgbbApiKey }) {
  const router = express.Router();
  const uploadLimiter = createRateLimiter('admin_upload', 30, 5 * 60 * 1000);
  const resolveLimiter = createRateLimiter('admin_resolve', 60, 5 * 60 * 1000);

  router.post('/resolve-image-url', resolveLimiter, async (req, res) => {
    try {
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!isValidHttpUrl(rawUrl)) {
        res.status(400).json({ error: 'Valid image URL is required.' });
        return;
      }
      const safeInput = await assertSafePublicHttpUrl(rawUrl);
      const url = await resolveImgbbDirectUrl(safeInput.toString());
      res.json({ url });
    } catch (err) {
      const msg = err?.message || '';
      if (msg.includes('Invalid') || msg.includes('permitted') || msg.includes('restricted')) {
        res.status(400).json({ error: msg });
        return;
      }
      res.status(500).json({ error: 'Failed to resolve image URL.' });
    }
  });

  router.post('/upload-image', uploadLimiter, async (req, res) => {
    try {
      const apiKey = typeof getImgbbApiKey === 'function'
        ? String(getImgbbApiKey() || '').trim().replace(/^["']|["']$/g, '')
        : '';
      if (!apiKey) {
        res.status(400).json({ error: 'IMGBB_API_KEY secret is not configured.' });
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
      if (imageBuffer.length > 8 * 1024 * 1024) {
        res.status(413).json({ error: 'Image size exceeds 8 MB limit.' });
        return;
      }

      if (!detectImageFormat(imageBuffer)) {
        res.status(400).json({ error: 'Unsupported or corrupted image file. Use PNG, JPEG, WEBP, or GIF.' });
        return;
      }

      const form = new URLSearchParams();
      form.append('key', apiKey);
      form.append('image', base64Clean);
      if (name) form.append('name', name);

      const upstream = await fetch('https://api.imgbb.com/1/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(20000),
      });

      const payload = await upstream.json();
      const rawUploadedUrl =
        payload.data?.image?.url || payload.data?.url || payload.data?.display_url;

      if (!upstream.ok || !payload.success || !rawUploadedUrl) {
        res.status(502).json({ error: payload.error?.message || 'ImgBB upload failed.' });
        return;
      }

      const url = normalizeImageHttpProtocol(rawUploadedUrl);
      res.json({ url, storage: 'imgbb' });
    } catch (err) {
      console.error('Image upload error:', err);
      res.status(500).json({ error: 'Image upload failed.' });
    }
  });

  return router;
}

module.exports = { createImageUploadRouter, resolveImgbbDirectUrl };

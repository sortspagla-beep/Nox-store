import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  extractFilenameFromHeadersAndUrl,
  resolveDirectDownloadTarget,
  sanitizeDownloadFilename,
  VERCEL_SAFE_PROXY_MAX_BYTES,
} from '../_downloadUtils.ts';

function sendJson(res: ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(JSON.stringify(body));
}

function getQueryParam(req: IncomingMessage, key: string): string {
  try {
    const parsed = new URL(req.url || '/', 'http://localhost');
    const val = parsed.searchParams.get(key);
    if (typeof val === 'string') return val.trim();
  } catch {
    // ignore URL parse error
  }
  const reqQuery = (req as { query?: Record<string, string | string[]> }).query;
  const raw = reqQuery?.[key];
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0].trim();
  return '';
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed.' });
    return;
  }

  const secFetchSite = req.headers['sec-fetch-site'];
  if (secFetchSite === 'cross-site') {
    sendJson(res, 403, { error: 'Cross-site download requests are blocked.' });
    return;
  }

  const rawUrl = getQueryParam(req, 'url');
  const nameHint = getQueryParam(req, 'name');
  if (!rawUrl) {
    sendJson(res, 400, { error: 'Download URL is required.' });
    return;
  }

  try {
    const result = await resolveDirectDownloadTarget(rawUrl, 15000);
    if (result.ok) {
      const filename = extractFilenameFromHeadersAndUrl(
        result.response.headers,
        result.finalUrl,
        nameHint
      );
      const contentLengthRaw = result.response.headers.get('content-length');
      const contentLength =
        contentLengthRaw && /^\d+$/.test(contentLengthRaw) ? Number(contentLengthRaw) : 0;

      await result.response.body?.cancel().catch(() => {});

      if (process.env.VERCEL && contentLength > VERCEL_SAFE_PROXY_MAX_BYTES) {
        sendJson(res, 200, {
          downloadable: true,
          mode: 'direct',
          filename,
          directUrl: result.finalUrl,
        });
        return;
      }

      sendJson(res, 200, {
        downloadable: true,
        mode: 'proxy',
        filename,
        proxyUrl: `/api/download?url=${encodeURIComponent(result.resolvedUrl)}&name=${encodeURIComponent(filename)}`,
      });
      return;
    }

    sendJson(res, 200, {
      downloadable: false,
      mode: 'unavailable',
      filename: sanitizeDownloadFilename(nameHint || 'app-download'),
      error: result.error,
    });
  } catch (err) {
    const msg = (err as Error)?.message || 'Unable to prepare download.';
    if (
      msg.includes('Invalid') ||
      msg.includes('permitted') ||
      msg.includes('restricted')
    ) {
      sendJson(res, 400, { error: msg || 'Invalid download URL.' });
      return;
    }
    sendJson(res, 200, {
      downloadable: false,
      mode: 'unavailable',
      filename: sanitizeDownloadFilename(nameHint || 'app-download'),
      error: 'Unable to prepare a direct download from this link.',
    });
  }
}

import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import {
  extractFilenameFromHeadersAndUrl,
  MAX_DOWNLOAD_BYTES,
  resolveDirectDownloadTarget,
  sanitizeDownloadContentType,
} from './_downloadUtils.ts';

export const maxDuration = 300;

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

  try {
    const rawUrl = getQueryParam(req, 'url');
    const nameHint = getQueryParam(req, 'name');
    if (!rawUrl) {
      sendJson(res, 400, { error: 'Download URL is required.' });
      return;
    }

    const result = await resolveDirectDownloadTarget(rawUrl, 25000);
    if (!result.ok || !result.response.body) {
      sendJson(res, 422, {
        error: result.ok ? 'Upstream URL did not return a downloadable file.' : result.error,
      });
      return;
    }

    const { response, finalUrl } = result;
    const contentLengthRaw = response.headers.get('content-length');
    if (contentLengthRaw && /^\d+$/.test(contentLengthRaw) && Number(contentLengthRaw) > MAX_DOWNLOAD_BYTES) {
      await response.body?.cancel().catch(() => {});
      sendJson(res, 413, { error: 'Download file exceeds the 512 MB proxy limit.' });
      return;
    }

    const filename = extractFilenameFromHeadersAndUrl(response.headers, finalUrl, nameHint);
    const contentType = sanitizeDownloadContentType(response.headers.get('content-type'));

    res.statusCode = 200;
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    const upstreamEncoding = (response.headers.get('content-encoding') || '').trim().toLowerCase();
    if (
      (!upstreamEncoding || upstreamEncoding === 'identity') &&
      contentLengthRaw &&
      /^\d+$/.test(contentLengthRaw)
    ) {
      res.setHeader('Content-Length', contentLengthRaw);
    }

    const nodeStream = Readable.fromWeb(response.body as unknown as NodeReadableStream);
    let streamedBytes = 0;
    nodeStream.on('data', (chunk: Buffer) => {
      streamedBytes += chunk.length;
      if (streamedBytes > MAX_DOWNLOAD_BYTES) {
        nodeStream.destroy(new Error('File size limit exceeded.'));
      }
    });
    res.on('close', () => {
      if (!res.writableEnded) {
        nodeStream.destroy();
      }
    });
    nodeStream.on('error', () => {
      if (!res.headersSent) {
        sendJson(res, 502, { error: 'Download stream interrupted.' });
      } else {
        res.end();
      }
    });
    nodeStream.pipe(res);
  } catch (err) {
    const msg = (err as Error)?.message || 'Download failed.';
    if (!res.headersSent) {
      sendJson(res, 400, { error: msg });
    }
  }
}

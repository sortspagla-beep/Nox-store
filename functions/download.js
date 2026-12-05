const dns = require('node:dns/promises');
const net = require('node:net');
const path = require('node:path');
const { Readable } = require('node:stream');
const express = require('express');

const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const CLOUD_FUNCTION_SAFE_PROXY_MAX_BYTES = 28 * 1024 * 1024; // under 32 MiB Cloud Functions response cap

const PREFERRED_DOWNLOAD_EXTENSIONS = [
  '.apk',
  '.aab',
  '.xapk',
  '.ipa',
  '.zip',
  '.exe',
  '.msi',
  '.dmg',
  '.pkg',
  '.deb',
  '.rpm',
  '.appimage',
  '.tar.gz',
  '.7z',
];

const BROWSER_DOWNLOAD_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,application/octet-stream,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Accept-Encoding': 'identity',
};

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIpAddress(ip) {
  const normalized = ip.trim().toLowerCase();
  const zoneIndex = normalized.indexOf('%');
  const bareIp = zoneIndex === -1 ? normalized : normalized.slice(0, zoneIndex);
  const ipVersion = net.isIP(bareIp);
  if (ipVersion === 4) {
    return isPrivateIpv4(bareIp);
  }
  if (ipVersion === 6) {
    if (bareIp === '::' || bareIp === '::1') return true;
    if (bareIp.startsWith('::ffff:')) {
      const v4 = bareIp.slice('::ffff:'.length);
      if (net.isIP(v4) === 4) return isPrivateIpv4(v4);
    }
    if (bareIp.startsWith('fc') || bareIp.startsWith('fd')) return true;
    if (/^fe[89ab]/.test(bareIp)) return true;
    return false;
  }
  return true;
}

async function assertSafePublicHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Invalid download URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP(S) download URLs are permitted.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Download URLs cannot contain embedded credentials.');
  }
  const host = parsed.hostname.trim().toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Download host is not permitted.');
  }
  if (net.isIP(host)) {
    if (isPrivateIpAddress(host)) {
      throw new Error('Private IP addresses are not permitted.');
    }
    return parsed;
  }
  const records = await dns.lookup(host, { all: true });
  if (!records || records.length === 0 || records.some((r) => isPrivateIpAddress(r.address))) {
    throw new Error('Download host resolved to a restricted network address.');
  }
  return parsed;
}

function normalizeKnownDownloadUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      return '';
    }
    u.username = '';
    u.password = '';
    const host = u.hostname.toLowerCase();
    if (host === 'github.com' || host === 'www.github.com') {
      const blobMatch = u.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
      if (blobMatch) {
        return `https://github.com/${blobMatch[1]}/${blobMatch[2]}/raw/${blobMatch[3]}`;
      }
    }
    if (host === 'drive.google.com') {
      const fileMatch = u.pathname.match(/\/file\/d\/([^/]+)/);
      const id = fileMatch?.[1] || u.searchParams.get('id');
      if (id) {
        return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;
      }
    }
    if (host === 'www.dropbox.com' || host === 'dropbox.com') {
      u.searchParams.set('dl', '1');
      return u.toString();
    }
    return u.toString();
  } catch {
    return String(rawUrl || '').trim();
  }
}

function decodeHtmlEntities(input) {
  return String(input || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x2F;/gi, '/');
}

function getPreferredExtensionRank(candidateUrl) {
  try {
    const pathname = new URL(candidateUrl).pathname.toLowerCase();
    for (let i = 0; i < PREFERRED_DOWNLOAD_EXTENSIONS.length; i += 1) {
      if (pathname.endsWith(PREFERRED_DOWNLOAD_EXTENSIONS[i])) {
        return i;
      }
    }
  } catch {
    // ignore malformed URL
  }
  return -1;
}

function pickBestDownloadCandidate(urls) {
  let bestUrl = null;
  let bestRank = Number.MAX_SAFE_INTEGER;
  for (const raw of urls) {
    const rank = getPreferredExtensionRank(raw);
    if (rank !== -1 && rank < bestRank) {
      bestRank = rank;
      bestUrl = raw;
    }
  }
  return bestUrl || urls[0] || null;
}

async function readLimitedTextBody(response, maxBytes = 512 * 1024) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      if (remaining <= 0) {
        await reader.cancel().catch(() => {});
        break;
      }
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    // ignore
  }
  return Buffer.concat(chunks).toString('utf8');
}

function extractHtmlAttribute(tagHtml, attrName) {
  const regex = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = tagHtml.match(regex);
  if (!match) return null;
  const raw = match[1] ?? match[2] ?? match[3] ?? '';
  return decodeHtmlEntities(raw).trim();
}

function extractDownloadCandidateFromHtml(html, pageUrl) {
  const resolveRelative = (raw) => {
    if (!raw) return null;
    const trimmed = decodeHtmlEntities(raw).trim();
    if (!trimmed || trimmed.startsWith('#') || /^(?:javascript|mailto|data):/i.test(trimmed)) {
      return null;
    }
    try {
      const resolved = new URL(trimmed, pageUrl);
      if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') return null;
      if (resolved.toString() === pageUrl) return null;
      return resolved.toString();
    } catch {
      return null;
    }
  };

  for (const match of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const attrs = match[1] || '';
    const inner = match[2] || '';
    const formId = extractHtmlAttribute(`<form ${attrs}>`, 'id');
    const actionAttr = extractHtmlAttribute(`<form ${attrs}>`, 'action');
    const isDriveForm =
      formId === 'download-form' ||
      (actionAttr && /(?:drive\.usercontent\.google\.com\/download|drive\.google\.com\/uc)/i.test(actionAttr));
    if (isDriveForm && actionAttr) {
      const resolvedAction = resolveRelative(actionAttr);
      if (resolvedAction) {
        const target = new URL(resolvedAction);
        for (const inputMatch of inner.matchAll(/<input\b[^>]*>/gi)) {
          const name = extractHtmlAttribute(inputMatch[0], 'name');
          const value = extractHtmlAttribute(inputMatch[0], 'value') ?? '';
          if (name) target.searchParams.set(name, value);
        }
        if (!target.searchParams.has('confirm')) {
          target.searchParams.set('confirm', 't');
        }
        return target.toString();
      }
    }
  }

  const anchorMatches = Array.from(html.matchAll(/<a\b[^>]*>/gi));
  for (const match of anchorMatches) {
    const tag = match[0];
    const id = extractHtmlAttribute(tag, 'id');
    const ariaLabel = extractHtmlAttribute(tag, 'aria-label');
    if (id === 'downloadButton' || ariaLabel?.toLowerCase() === 'download file') {
      const scrambled = extractHtmlAttribute(tag, 'data-scrambled-url');
      if (scrambled) {
        try {
          const decoded = Buffer.from(scrambled, 'base64').toString('utf8');
          const resolvedScrambled = resolveRelative(decoded);
          if (resolvedScrambled) return resolvedScrambled;
        } catch {
          // ignore
        }
      }
      const href = resolveRelative(extractHtmlAttribute(tag, 'href'));
      if (href) return href;
    }
  }

  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    const equiv = extractHtmlAttribute(tag, 'http-equiv');
    if (equiv?.toLowerCase() === 'refresh') {
      const content = extractHtmlAttribute(tag, 'content') || '';
      const urlMatch = content.match(/url\s*=\s*['"]?([^'";\s>]+)['"]?/i);
      const resolvedMeta = resolveRelative(urlMatch?.[1]);
      if (resolvedMeta) return resolvedMeta;
    }
  }

  const explicitDownloadLinks = [];
  const extensionMatchedLinks = [];
  for (const match of anchorMatches) {
    const tag = match[0];
    const href = resolveRelative(extractHtmlAttribute(tag, 'href'));
    if (!href) continue;
    if (/\bdownload\b/i.test(tag)) explicitDownloadLinks.push(href);
    if (getPreferredExtensionRank(href) !== -1) extensionMatchedLinks.push(href);
  }

  if (extensionMatchedLinks.length > 0) return pickBestDownloadCandidate(extensionMatchedLinks);
  if (explicitDownloadLinks.length > 0) return explicitDownloadLinks[0];
  return null;
}

async function resolveGithubReleaseAssetUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') return null;

    const expandedMatch = u.pathname.match(/^\/([^/]+)\/([^/]+)\/releases\/expanded_assets\/([^/]+)\/?$/);
    const tagMatch = u.pathname.match(/^\/([^/]+)\/([^/]+)\/releases\/tag\/([^/]+)\/?$/);
    const latestMatch = u.pathname.match(/^\/([^/]+)\/([^/]+)\/releases\/latest\/?$/);
    const rootReleasesMatch = u.pathname.match(/^\/([^/]+)\/([^/]+)\/releases\/?$/);
    const repoRootMatch = u.pathname.match(/^\/([^/]+)\/([^/]+)\/?$/);

    const owner = (expandedMatch || tagMatch || latestMatch || rootReleasesMatch || repoRootMatch)?.[1];
    const repo = (expandedMatch || tagMatch || latestMatch || rootReleasesMatch || repoRootMatch)?.[2];
    if (!owner || !repo) return null;

    const reservedOwners = new Set([
      'features', 'explore', 'topics', 'trending', 'collections', 'events',
      'sponsors', 'settings', 'notifications', 'login', 'signup', 'pricing',
      'enterprise', 'marketplace', 'about', 'orgs',
    ]);
    if (repoRootMatch && reservedOwners.has(owner.toLowerCase())) return null;

    if (!expandedMatch) {
      const apiUrl = tagMatch
        ? `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/tags/${encodeURIComponent(tagMatch[3])}`
        : `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`;
      try {
        const resp = await fetch(apiUrl, {
          redirect: 'manual',
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'NoxStudioStore/1.0' },
          signal: AbortSignal.timeout(8000),
        });
        if (resp.ok) {
          const json = await resp.json().catch(() => null);
          const assets = Array.isArray(json?.assets) ? json.assets : [];
          const assetUrls = assets.map((a) => a.browser_download_url).filter(Boolean);
          const best = pickBestDownloadCandidate(assetUrls);
          if (best) {
            const safeAsset = await assertSafePublicHttpUrl(best);
            return safeAsset.toString();
          }
        } else {
          await resp.body?.cancel().catch(() => {});
        }
      } catch {
        // fall through
      }
    }

    let targetTag = expandedMatch?.[3] || tagMatch?.[3] || '';
    if (!targetTag) {
      const latestPageUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`;
      const safeLatest = await assertSafePublicHttpUrl(latestPageUrl);
      const latestResp = await fetch(safeLatest.toString(), {
        redirect: 'manual',
        headers: BROWSER_DOWNLOAD_HEADERS,
        signal: AbortSignal.timeout(8000),
      });
      const location = latestResp.headers.get('location') || '';
      await latestResp.body?.cancel().catch(() => {});
      const redirectTagMatch = location.match(/\/releases\/tag\/([^/?#]+)/);
      if (redirectTagMatch?.[1]) targetTag = decodeURIComponent(redirectTagMatch[1]);
    }
    if (!targetTag) return null;

    const expandedUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/expanded_assets/${encodeURIComponent(targetTag)}`;
    const safeExpanded = await assertSafePublicHttpUrl(expandedUrl);
    const expandedResp = await fetch(safeExpanded.toString(), {
      redirect: 'manual',
      headers: BROWSER_DOWNLOAD_HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    if (!expandedResp.ok) {
      await expandedResp.body?.cancel().catch(() => {});
      return null;
    }
    const html = await readLimitedTextBody(expandedResp, 512 * 1024);
    const foundAssets = [];
    for (const match of html.matchAll(/href=["'](\/[^"'?#]+\/releases\/download\/[^"']+)["']/gi)) {
      foundAssets.push(`https://github.com${decodeHtmlEntities(match[1])}`);
    }
    const bestHtmlAsset = pickBestDownloadCandidate(foundAssets);
    if (!bestHtmlAsset) return null;
    const safeAsset = await assertSafePublicHttpUrl(bestHtmlAsset);
    return safeAsset.toString();
  } catch {
    return null;
  }
}

function mergeSetCookieHeaders(cookieJar, host, headers) {
  const rawCookies = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  if (!rawCookies || rawCookies.length === 0) return;
  let hostJar = cookieJar.get(host);
  if (!hostJar) {
    hostJar = new Map();
    cookieJar.set(host, hostJar);
  }
  for (const cookieStr of rawCookies) {
    const firstPart = cookieStr.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = firstPart.slice(0, eqIdx).trim();
    const val = firstPart.slice(eqIdx + 1).trim();
    if (key) hostJar.set(key, val);
  }
}

function getCookieHeaderForHost(cookieJar, host) {
  const hostJar = cookieJar.get(host);
  if (!hostJar || hostJar.size === 0) return undefined;
  return Array.from(hostJar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function isDirectDownloadResponse(response) {
  const cd = (response.headers.get('content-disposition') || '').toLowerCase();
  const ct = (response.headers.get('content-type') || '').toLowerCase();
  if (cd.includes('attachment')) return true;
  if (!ct) return true;
  return !ct.includes('text/html') && !ct.includes('application/xhtml+xml');
}

async function safeFetchDownloadUpstream(initialUrl, timeoutMs = 20000, cookieJar = new Map()) {
  let currentUrl = initialUrl;
  for (let hop = 0; hop < 8; hop += 1) {
    const safeUrl = await assertSafePublicHttpUrl(currentUrl);
    const host = safeUrl.hostname.toLowerCase();
    const cookieHeader = getCookieHeaderForHost(cookieJar, host);
    const response = await fetch(safeUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        ...BROWSER_DOWNLOAD_HEADERS,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    mergeSetCookieHeaders(cookieJar, host, response.headers);

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location) throw new Error('Upstream redirect missing Location header.');
      currentUrl = new URL(location, safeUrl).toString();
      continue;
    }
    return { response, finalUrl: safeUrl.toString() };
  }
  throw new Error('Too many redirects while resolving download.');
}

async function resolveDirectDownloadTarget(rawUrl, timeoutMs) {
  const preNormalized = normalizeKnownDownloadUrl(rawUrl);
  const safeInitial = await assertSafePublicHttpUrl(preNormalized || rawUrl);
  let candidateUrl = safeInitial.toString();

  const ghAsset = await resolveGithubReleaseAssetUrl(candidateUrl);
  if (ghAsset) candidateUrl = ghAsset;

  const cookieJar = new Map();
  const visited = new Set();

  for (let htmlHop = 0; htmlHop < 3; htmlHop += 1) {
    if (visited.has(candidateUrl)) break;
    visited.add(candidateUrl);

    const { response, finalUrl } = await safeFetchDownloadUpstream(candidateUrl, timeoutMs, cookieJar);
    if (response.ok && isDirectDownloadResponse(response)) {
      return { ok: true, response, finalUrl, resolvedUrl: candidateUrl };
    }

    const ct = (response.headers.get('content-type') || '').toLowerCase();
    const isHtml = ct.includes('text/html') || ct.includes('application/xhtml+xml');
    if (response.ok && isHtml) {
      const html = await readLimitedTextBody(response, 512 * 1024);
      const nextCandidate = extractDownloadCandidateFromHtml(html, finalUrl);
      if (nextCandidate) {
        const normalizedNext = normalizeKnownDownloadUrl(nextCandidate);
        const safeNext = await assertSafePublicHttpUrl(normalizedNext || nextCandidate);
        const ghNext = await resolveGithubReleaseAssetUrl(safeNext.toString());
        candidateUrl = ghNext || safeNext.toString();
        continue;
      }
      return {
        ok: false,
        status: 422,
        error: 'This link points to a webpage without a direct downloadable file.',
      };
    }

    const upstreamStatus = response.status;
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      status: upstreamStatus || 502,
      error:
        upstreamStatus === 404
          ? 'Download file was not found at the provided link.'
          : upstreamStatus === 401 || upstreamStatus === 403
            ? 'The host blocked direct file download from this link.'
            : 'Unable to fetch a downloadable file from this link.',
    };
  }

  return {
    ok: false,
    status: 422,
    error: 'Unable to locate a direct downloadable file at this link.',
  };
}

function sanitizeDownloadFilename(rawName, fallback = 'app-download') {
  const cleaned = path
    .basename(String(rawName || ''))
    .replace(/[\r\n"\\/;:*?<>|]+/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return cleaned.slice(0, 140) || fallback;
}

function extractFilenameFromHeadersAndUrl(headers, finalUrl, fallbackHint) {
  const cd = headers.get('content-disposition') || '';
  const utf8Match = cd.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return sanitizeDownloadFilename(decodeURIComponent(utf8Match[1].trim()));
    } catch {
      // ignore
    }
  }
  const plainMatch = cd.match(/filename\s*=\s*"?([^";]+)"?/i);
  if (plainMatch?.[1]) {
    return sanitizeDownloadFilename(plainMatch[1].trim());
  }
  try {
    const u = new URL(finalUrl);
    const seg = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    if (seg && seg.includes('.')) return sanitizeDownloadFilename(seg);
  } catch {
    // ignore
  }
  const ct = (headers.get('content-type') || '').toLowerCase();
  const base = sanitizeDownloadFilename(fallbackHint || 'app-download');
  if (!base.includes('.') && ct.includes('android.package-archive')) {
    return `${base}.apk`;
  }
  return base;
}

function sanitizeDownloadContentType(rawHeader) {
  const base = String(rawHeader || '').split(';')[0].replace(/[\r\n]/g, '').trim().toLowerCase();
  if (!base || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(base)) {
    return 'application/octet-stream';
  }
  const blockedActiveTypes = new Set([
    'text/html',
    'application/xhtml+xml',
    'image/svg+xml',
    'text/javascript',
    'application/javascript',
    'application/x-javascript',
    'text/xml',
    'application/xml',
  ]);
  if (blockedActiveTypes.has(base)) {
    return 'application/octet-stream';
  }
  return base;
}

function createDownloadRouter() {
  const router = express.Router();

  router.get('/prepare', async (req, res) => {
    if (req.get('sec-fetch-site') === 'cross-site') {
      res.status(403).json({ error: 'Cross-site download requests are blocked.' });
      return;
    }

    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const nameHint = typeof req.query.name === 'string' ? req.query.name.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ error: 'Download URL is required.' });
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

        if (contentLength > CLOUD_FUNCTION_SAFE_PROXY_MAX_BYTES) {
          res.json({
            downloadable: true,
            mode: 'direct',
            filename,
            directUrl: result.finalUrl,
          });
          return;
        }

        res.json({
          downloadable: true,
          mode: 'proxy',
          filename,
          proxyUrl: `/api/download?url=${encodeURIComponent(result.resolvedUrl)}&name=${encodeURIComponent(filename)}`,
        });
        return;
      }

      res.json({
        downloadable: false,
        mode: 'unavailable',
        filename: sanitizeDownloadFilename(nameHint || 'app-download'),
        error: result.error,
      });
    } catch (err) {
      const msg = err?.message || 'Unable to prepare download.';
      if (msg.includes('Invalid') || msg.includes('permitted') || msg.includes('restricted')) {
        res.status(400).json({ error: msg || 'Invalid download URL.' });
        return;
      }
      res.json({
        downloadable: false,
        mode: 'unavailable',
        filename: sanitizeDownloadFilename(nameHint || 'app-download'),
        error: 'Unable to prepare a direct download from this link.',
      });
    }
  });

  router.get('/', async (req, res) => {
    if (req.get('sec-fetch-site') === 'cross-site') {
      res.status(403).json({ error: 'Cross-site download requests are blocked.' });
      return;
    }

    try {
      const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
      const nameHint = typeof req.query.name === 'string' ? req.query.name.trim() : '';
      if (!rawUrl) {
        res.status(400).json({ error: 'Download URL is required.' });
        return;
      }

      const result = await resolveDirectDownloadTarget(rawUrl, 25000);
      if (!result.ok || !result.response.body) {
        res.status(422).json({
          error: result.ok ? 'Upstream URL did not return a downloadable file.' : result.error,
        });
        return;
      }

      const { response, finalUrl } = result;
      const contentLengthRaw = response.headers.get('content-length');
      if (contentLengthRaw && /^\d+$/.test(contentLengthRaw) && Number(contentLengthRaw) > MAX_DOWNLOAD_BYTES) {
        await response.body?.cancel().catch(() => {});
        res.status(413).json({ error: 'Download file exceeds the 512 MB proxy limit.' });
        return;
      }

      const filename = extractFilenameFromHeadersAndUrl(response.headers, finalUrl, nameHint);
      const contentType = sanitizeDownloadContentType(response.headers.get('content-type'));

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

      const nodeStream = Readable.fromWeb(response.body);
      let streamedBytes = 0;
      nodeStream.on('data', (chunk) => {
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
          res.status(502).json({ error: 'Download stream interrupted.' });
        } else {
          res.end();
        }
      });
      nodeStream.pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(400).json({ error: err?.message || 'Download failed.' });
      }
    }
  });

  return router;
}

module.exports = { createDownloadRouter };

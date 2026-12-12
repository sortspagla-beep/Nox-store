import 'dotenv/config';
import crypto from 'crypto';
import dns from 'dns/promises';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { Readable } from 'stream';
import type { ReadableStream as NodeReadableStream } from 'stream/web';
import express, { type Request, type Response, type NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import { initializeApp, cert, getApps, type App as FirebaseAdminApp } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';

const PORT = 3000;
const PROJECT_ID = 'nox-2-a3244';
const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
const SESSION_COOKIE_NAME = '__session';
const SESSION_TTL_MS = 4 * 60 * 60 * 1000;

const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

interface AppVersionRecord {
  id: string;
  version: string;
  externalUrl: string;
  releaseNotes?: string;
  releasedAt: string;
}

interface AppRecord {
  id: string;
  name: string;
  slug: string;
  iconUrl: string;
  shortDescription: string;
  fullDescription: string;
  category: string;
  screenshots: string[];
  externalUrl: string;
  version: string;
  latestReleaseNotes?: string;
  versions?: AppVersionRecord[];
  featured: boolean;
  status: 'draft' | 'published';
  createdAt: string;
  updatedAt: string;
}

interface CategoryRecord {
  id: string;
  name: string;
  slug: string;
  description: string;
  order: number;
  createdAt: string;
  updatedAt: string;
}

interface StoreSettingsRecord {
  storeName: string;
  tagline: string;
  announcementText: string;
  supportEmail: string;
  primaryCtaLabel: string;
  maintenanceMode: boolean;
  featuredLimit: number;
  updatedAt: string;
}

type AdType = 'image' | 'text' | 'both';

interface AdRecord {
  id: string;
  adType: AdType;
  imageUrl: string;
  textContent: string;
  targetUrl: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

interface SessionPayload {
  jti: string;
  uid: string;
  email: string;
  name: string;
  picture: string;
  iat: number;
  exp: number;
}

// ---------- Firebase Admin Initialization (Application Default Credentials) ----------
function getAdminApp(): FirebaseAdminApp {
  if (getApps().length === 0) {
    const saRaw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (saRaw && saRaw.trim().startsWith('{')) {
      return initializeApp({
        credential: cert(JSON.parse(saRaw)),
        projectId: PROJECT_ID,
      });
    }
    return initializeApp({
      projectId: PROJECT_ID,
    });
  }
  return getApps()[0];
}

const adminApp = getAdminApp();
const adminDb: Firestore = getFirestore(adminApp);
const adminAuth: Auth = getAuth(adminApp);

const DEFAULT_ADMIN_EMAILS = ['sortspagla@gmail.com'];

function isAllowedAdminEmail(email: string | undefined): boolean {
  if (!email) return false;
  const raw = process.env.ADMIN_ALLOWED_EMAILS?.trim();
  const parsed = raw
    ? raw
        .split(',')
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean)
    : DEFAULT_ADMIN_EMAILS;
  const allowed = parsed.length > 0 ? parsed : DEFAULT_ADMIN_EMAILS;
  return allowed.includes(email.trim().toLowerCase());
}

// ---------- Session & CSRF Helpers ----------
function signSessionToken(payload: SessionPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySessionToken(token: string | undefined): SessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!payload.jti || !payload.uid || !payload.exp || Date.now() > payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function deriveCsrfToken(sessionJti: string): string {
  return crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`csrf:${sessionJti}`)
    .digest('base64url');
}

function setSessionCookie(res: Response, token: string): void {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    path: '/',
    maxAge: SESSION_TTL_MS,
  });
}

function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    path: '/',
  });
}

// ---------- Rate Limiting (Bounded & Auto-Pruned) ----------
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
const MAX_RATE_BUCKETS = 10000;

function pruneExpiredRateBuckets(now: number): void {
  for (const [k, v] of rateBuckets.entries()) {
    if (now > v.resetAt) {
      rateBuckets.delete(k);
    }
  }
  if (rateBuckets.size > MAX_RATE_BUCKETS) {
    const excess = rateBuckets.size - MAX_RATE_BUCKETS;
    let removed = 0;
    for (const k of rateBuckets.keys()) {
      rateBuckets.delete(k);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

const ratePruneTimer = setInterval(() => pruneExpiredRateBuckets(Date.now()), 5 * 60 * 1000);
ratePruneTimer.unref?.();

function rateLimit(keyPrefix: string, maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    if (rateBuckets.size > 1000) {
      pruneExpiredRateBuckets(now);
    }
    const bucket = rateBuckets.get(key);

    if (!bucket || now > bucket.resetAt) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    if (bucket.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Too many requests. Try again in ${retryAfterSec} seconds.`,
      });
      return;
    }

    bucket.count += 1;
    next();
  };
}

// ---------- Origin, Header & Session Verification ----------
function verifyOrigin(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  if (req.get('sec-fetch-site') === 'cross-site') {
    res.status(403).json({ error: 'Cross-site mutation blocked.' });
    return;
  }

  const forwardedHost = req.get('x-forwarded-host');
  const host = (forwardedHost || req.get('host') || '').split(',')[0].trim().toLowerCase();
  const origin = req.get('origin');
  const referer = req.get('referer');

  let sourceHost = '';
  if (origin) {
    try {
      sourceHost = new URL(origin).host.toLowerCase();
    } catch {
      res.status(400).json({ error: 'Invalid request origin.' });
      return;
    }
  } else if (referer) {
    try {
      sourceHost = new URL(referer).host.toLowerCase();
    } catch {
      res.status(400).json({ error: 'Invalid request referer.' });
      return;
    }
  }

  if (sourceHost && host && sourceHost !== host) {
    res.status(403).json({ error: 'Cross-origin mutation blocked.' });
    return;
  }

  if (req.get('x-requested-with') !== 'XMLHttpRequest') {
    res.status(400).json({ error: 'Missing required security header.' });
    return;
  }

  next();
}

function requireAdminSession(req: Request, res: Response, next: NextFunction): void {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  const session = verifySessionToken(token);
  if (!session || !session.uid || !isAllowedAdminEmail(session.email)) {
    clearSessionCookie(res);
    res.status(401).json({ error: 'Authorized Google sign-in required. Please sign in to continue.' });
    return;
  }

  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const providedCsrf = req.get('x-csrf-token') || '';
  const expectedCsrf = deriveCsrfToken(session.jti);
  const a = Buffer.from(providedCsrf);
  const b = Buffer.from(expectedCsrf);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(401).json({ error: 'Invalid or missing CSRF token.' });
    return;
  }

  next();
}

// ---------- Validation Helpers ----------
function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function isValidDocId(id: string): boolean {
  return Boolean(id) && id.length <= 128 && !/[\/\\\s]|\.\./.test(id);
}

function isValidHttpUrl(raw: string): boolean {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const u = new URL(raw.trim());
    if (u.username || u.password) return false;
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function isValidImageUrl(raw: string): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (/^\/api\/photo\/[A-Za-z0-9_-]+$/.test(trimmed)) {
    return true;
  }
  if (/^\/uploads\/[a-f0-9-]+\.(png|jpg|webp|gif)$/i.test(trimmed)) {
    return true;
  }
  return isValidHttpUrl(trimmed);
}

function isValidAdImageSource(raw: string): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length > 750000) return false;
  if (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    return true;
  }
  return isValidImageUrl(trimmed);
}

async function resolveImageUrl(raw: string): Promise<string> {
  // Uploaded images are stored on Telegram and referenced by same-origin
  // /api/photo/<file_id> URLs, so resolving is a passthrough.
  return raw.trim();
}

// ---------- Same-Page Download Resolver & SSRF-Safe Streamer ----------
function isPrivateIpAddress(ip: string): boolean {
  let clean = ip.trim().toLowerCase();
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

async function assertSafePublicHttpUrl(rawUrl: string): Promise<URL> {
  const trimmed = (rawUrl || '').trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid download URL.');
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

function normalizeKnownDownloadUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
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
    return rawUrl.trim();
  }
}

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

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x2F;/gi, '/');
}

function getPreferredExtensionRank(candidateUrl: string): number {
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

function pickBestDownloadCandidate(urls: string[]): string | null {
  let bestUrl: string | null = null;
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

const BROWSER_DOWNLOAD_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml;q=0.9,application/octet-stream,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Accept-Encoding': 'identity',
};

async function readLimitedTextBody(response: globalThis.Response, maxBytes = 512 * 1024): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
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
    // ignore stream cancellation errors
  }
  return Buffer.concat(chunks).toString('utf8');
}

function extractHtmlAttribute(tagHtml: string, attrName: string): string | null {
  const regex = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = tagHtml.match(regex);
  if (!match) return null;
  const raw = match[1] ?? match[2] ?? match[3] ?? '';
  return decodeHtmlEntities(raw).trim();
}

function extractDownloadCandidateFromHtml(html: string, pageUrl: string): string | null {
  const resolveRelative = (raw: string | null | undefined): string | null => {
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

  // 1. Google Drive virus-scan confirmation form (<form id="download-form" ...>)
  const formMatches = html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi);
  for (const match of formMatches) {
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
        const inputMatches = inner.matchAll(/<input\b[^>]*>/gi);
        for (const inputMatch of inputMatches) {
          const name = extractHtmlAttribute(inputMatch[0], 'name');
          const value = extractHtmlAttribute(inputMatch[0], 'value') ?? '';
          if (name) {
            target.searchParams.set(name, value);
          }
        }
        if (!target.searchParams.has('confirm')) {
          target.searchParams.set('confirm', 't');
        }
        return target.toString();
      }
    }
  }

  // 2. MediaFire direct download button (supports plain href and data-scrambled-url)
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
          // ignore malformed base64
        }
      }
      const href = resolveRelative(extractHtmlAttribute(tag, 'href'));
      if (href) return href;
    }
  }

  // 3. <meta http-equiv="refresh" content="...;url=...">
  const metaMatches = html.matchAll(/<meta\b[^>]*>/gi);
  for (const match of metaMatches) {
    const tag = match[0];
    const equiv = extractHtmlAttribute(tag, 'http-equiv');
    if (equiv?.toLowerCase() === 'refresh') {
      const content = extractHtmlAttribute(tag, 'content') || '';
      const urlMatch = content.match(/url\s*=\s*['"]?([^'";\s>]+)['"]?/i);
      const resolvedMeta = resolveRelative(urlMatch?.[1]);
      if (resolvedMeta) return resolvedMeta;
    }
  }

  // 4. Explicit <a download href="..."> or direct installer/archive links
  const explicitDownloadLinks: string[] = [];
  const extensionMatchedLinks: string[] = [];
  for (const match of anchorMatches) {
    const tag = match[0];
    const href = resolveRelative(extractHtmlAttribute(tag, 'href'));
    if (!href) continue;
    if (/\bdownload\b/i.test(tag)) {
      explicitDownloadLinks.push(href);
    }
    if (getPreferredExtensionRank(href) !== -1) {
      extensionMatchedLinks.push(href);
    }
  }

  if (extensionMatchedLinks.length > 0) {
    return pickBestDownloadCandidate(extensionMatchedLinks);
  }
  if (explicitDownloadLinks.length > 0) {
    return explicitDownloadLinks[0];
  }

  return null;
}

async function resolveGithubReleaseAssetUrl(rawUrl: string): Promise<string | null> {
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
      'features',
      'explore',
      'topics',
      'trending',
      'collections',
      'events',
      'sponsors',
      'settings',
      'notifications',
      'login',
      'signup',
      'pricing',
      'enterprise',
      'marketplace',
      'about',
      'orgs',
    ]);
    if (repoRootMatch && reservedOwners.has(owner.toLowerCase())) {
      return null;
    }

    // Try GitHub REST API first (unless URL explicitly points to expanded_assets)
    if (!expandedMatch) {
      const apiUrl = tagMatch
        ? `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/tags/${encodeURIComponent(tagMatch[3])}`
        : `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`;
      try {
        const resp = await fetch(apiUrl, {
          redirect: 'manual',
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'NoxStudioStore/1.0',
          },
          signal: AbortSignal.timeout(8000),
        });
        if (resp.ok) {
          const json = (await resp.json().catch(() => null)) as {
            assets?: Array<{ name?: string; browser_download_url?: string }>;
          } | null;
          const assets = Array.isArray(json?.assets) ? json.assets : [];
          const assetUrls = assets
            .map((a) => a.browser_download_url)
            .filter((val): val is string => typeof val === 'string' && val.length > 0);
          const best = pickBestDownloadCandidate(assetUrls);
          if (best) {
            const safeAsset = await assertSafePublicHttpUrl(best);
            return safeAsset.toString();
          }
        } else {
          await resp.body?.cancel().catch(() => {});
        }
      } catch {
        // fall through to expanded_assets HTML fallback
      }
    }

    // Fallback: resolve tag via /releases/latest redirect (if needed) and scrape /releases/expanded_assets/<tag>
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
      if (redirectTagMatch?.[1]) {
        targetTag = decodeURIComponent(redirectTagMatch[1]);
      }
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
    const downloadPathRegex = /href=["'](\/[^"'?#]+\/releases\/download\/[^"']+)["']/gi;
    const foundAssets: string[] = [];
    for (const match of html.matchAll(downloadPathRegex)) {
      const rel = decodeHtmlEntities(match[1]);
      foundAssets.push(`https://github.com${rel}`);
    }
    const bestHtmlAsset = pickBestDownloadCandidate(foundAssets);
    if (!bestHtmlAsset) return null;
    const safeAsset = await assertSafePublicHttpUrl(bestHtmlAsset);
    return safeAsset.toString();
  } catch {
    return null;
  }
}

function mergeSetCookieHeaders(
  cookieJar: Map<string, Map<string, string>>,
  host: string,
  headers: Headers
): void {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const rawCookies = typeof getSetCookie === 'function' ? getSetCookie.call(headers) : [];
  if (!rawCookies || rawCookies.length === 0) return;
  let hostJar = cookieJar.get(host);
  if (!hostJar) {
    hostJar = new Map<string, string>();
    cookieJar.set(host, hostJar);
  }
  for (const cookieStr of rawCookies) {
    const firstPart = cookieStr.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = firstPart.slice(0, eqIdx).trim();
    const val = firstPart.slice(eqIdx + 1).trim();
    if (key) {
      hostJar.set(key, val);
    }
  }
}

function getCookieHeaderForHost(
  cookieJar: Map<string, Map<string, string>>,
  host: string
): string | undefined {
  const hostJar = cookieJar.get(host);
  if (!hostJar || hostJar.size === 0) return undefined;
  return Array.from(hostJar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function safeFetchDownloadUpstream(
  initialUrl: string,
  timeoutMs = 20000,
  cookieJar: Map<string, Map<string, string>> = new Map()
): Promise<{ response: globalThis.Response; finalUrl: string }> {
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
      if (!location) {
        throw new Error('Upstream redirect missing Location header.');
      }
      currentUrl = new URL(location, safeUrl).toString();
      continue;
    }

    return { response, finalUrl: safeUrl.toString() };
  }
  throw new Error('Too many redirects while resolving download.');
}

async function resolveDirectDownloadTarget(
  rawUrl: string,
  timeoutMs: number
): Promise<
  | { ok: true; response: globalThis.Response; finalUrl: string; resolvedUrl: string }
  | { ok: false; status: number; error: string }
> {
  const preNormalized = normalizeKnownDownloadUrl(rawUrl);
  const safeInitial = await assertSafePublicHttpUrl(preNormalized || rawUrl);
  let candidateUrl = safeInitial.toString();

  const ghAsset = await resolveGithubReleaseAssetUrl(candidateUrl);
  if (ghAsset) {
    candidateUrl = ghAsset;
  }

  const cookieJar = new Map<string, Map<string, string>>();
  const visited = new Set<string>();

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

function sanitizeDownloadFilename(rawName: string, fallback = 'app-download'): string {
  const cleaned = path
    .basename(rawName || '')
    .replace(/[\r\n"\\/;:*?<>|]+/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return cleaned.slice(0, 140) || fallback;
}

function extractFilenameFromHeadersAndUrl(
  headers: Headers,
  finalUrl: string,
  fallbackHint?: string
): string {
  const cd = headers.get('content-disposition') || '';
  const utf8Match = cd.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return sanitizeDownloadFilename(decodeURIComponent(utf8Match[1].trim()));
    } catch {
      // ignore malformed encoding
    }
  }
  const plainMatch = cd.match(/filename\s*=\s*"?([^";]+)"?/i);
  if (plainMatch?.[1]) {
    return sanitizeDownloadFilename(plainMatch[1].trim());
  }
  try {
    const u = new URL(finalUrl);
    const seg = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    if (seg && seg.includes('.')) {
      return sanitizeDownloadFilename(seg);
    }
  } catch {
    // ignore URL parse error
  }
  const ct = (headers.get('content-type') || '').toLowerCase();
  const base = sanitizeDownloadFilename(fallbackHint || 'app-download');
  if (!base.includes('.') && ct.includes('android.package-archive')) {
    return `${base}.apk`;
  }
  return base;
}

function isDirectDownloadResponse(response: globalThis.Response): boolean {
  const cd = (response.headers.get('content-disposition') || '').toLowerCase();
  const ct = (response.headers.get('content-type') || '').toLowerCase();
  if (cd.includes('attachment')) return true;
  if (!ct) return true;
  return !ct.includes('text/html') && !ct.includes('application/xhtml+xml');
}

function sanitizeDownloadContentType(rawHeader: string | null): string {
  const base = (rawHeader || '').split(';')[0].replace(/[\r\n]/g, '').trim().toLowerCase();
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

function detectImageFormat(buf: Buffer): { ext: 'png' | 'jpg' | 'webp' | 'gif'; mime: string } | null {
  if (buf.length < 12) return null;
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

function sanitizeAppVersions(raw: unknown): { valid: boolean; error?: string; versions: AppVersionRecord[] } {
  if (raw === undefined || raw === null) {
    return { valid: true, versions: [] };
  }
  if (!Array.isArray(raw)) {
    return { valid: false, error: 'Versions must be an array.', versions: [] };
  }
  if (raw.length > 50) {
    return { valid: false, error: 'Maximum 50 previous versions are supported.', versions: [] };
  }
  const versions: AppVersionRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      return { valid: false, error: 'Invalid version entry.', versions: [] };
    }
    const rec = item as Record<string, unknown>;
    const ver = typeof rec.version === 'string' ? rec.version.trim() : '';
    const extUrl = typeof rec.externalUrl === 'string' ? rec.externalUrl.trim() : '';
    const notes = typeof rec.releaseNotes === 'string' ? rec.releaseNotes.trim() : '';
    const releasedAtRaw = typeof rec.releasedAt === 'string' ? rec.releasedAt.trim() : '';
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim().slice(0, 64) : crypto.randomUUID();
    if (ver.length < 1 || ver.length > 32) {
      return { valid: false, error: 'Each version entry must have a version (1-32 characters).', versions: [] };
    }
    if (!isValidHttpUrl(extUrl)) {
      return { valid: false, error: `Version ${ver} must have a valid http(s) download URL.`, versions: [] };
    }
    if (notes.length > 1000) {
      return { valid: false, error: `Release notes for v${ver} must be 1000 characters or fewer.`, versions: [] };
    }
    versions.push({
      id,
      version: ver,
      externalUrl: extUrl,
      ...(notes ? { releaseNotes: notes } : {}),
      releasedAt: releasedAtRaw && !Number.isNaN(Date.parse(releasedAtRaw)) ? releasedAtRaw : new Date().toISOString(),
    });
  }
  return { valid: true, versions };
}

function validateAppInput(body: Record<string, unknown>): {
  valid: boolean;
  error?: string;
  data?: Omit<AppRecord, 'id' | 'createdAt' | 'updatedAt'>;
} {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const rawSlug = typeof body.slug === 'string' ? body.slug.trim() : '';
  const slug = slugify(rawSlug || name);
  const iconUrl = typeof body.iconUrl === 'string' ? body.iconUrl.trim() : '';
  const shortDescription = typeof body.shortDescription === 'string' ? body.shortDescription.trim() : '';
  const fullDescription = typeof body.fullDescription === 'string' ? body.fullDescription.trim() : '';
  const category = typeof body.category === 'string' ? body.category.trim() : '';
  const externalUrl = typeof body.externalUrl === 'string' ? body.externalUrl.trim() : '';
  const version = typeof body.version === 'string' ? body.version.trim() : '';
  const latestReleaseNotes = typeof body.latestReleaseNotes === 'string' ? body.latestReleaseNotes.trim() : '';
  const featured = Boolean(body.featured);
  const status = body.status === 'published' ? 'published' : 'draft';

  const rawScreenshots = Array.isArray(body.screenshots) ? body.screenshots : [];
  const screenshots = rawScreenshots
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());

  if (name.length < 2 || name.length > 100) {
    return { valid: false, error: 'Application Name must be between 2 and 100 characters.' };
  }
  if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    return { valid: false, error: 'Slug must contain lowercase letters, numbers, and hyphens only.' };
  }
  if (!isValidImageUrl(iconUrl)) {
    return { valid: false, error: 'A valid Application Icon image or URL is required.' };
  }
  if (shortDescription.length < 5 || shortDescription.length > 220) {
    return { valid: false, error: 'Short Description must be between 5 and 220 characters.' };
  }
  if (fullDescription.length < 10 || fullDescription.length > 8000) {
    return { valid: false, error: 'Full Description must be between 10 and 8000 characters.' };
  }
  if (!category) {
    return { valid: false, error: 'Category is required.' };
  }
  if (screenshots.length > 12 || screenshots.some((s) => !isValidImageUrl(s))) {
    return { valid: false, error: 'All screenshots must be valid uploaded images or http(s) URLs (maximum 12).' };
  }
  if (!isValidHttpUrl(externalUrl)) {
    return { valid: false, error: 'A valid External Download / Access URL is required.' };
  }
  if (version.length < 1 || version.length > 32) {
    return { valid: false, error: 'Version is required (max 32 characters).' };
  }
  if (latestReleaseNotes.length > 1000) {
    return { valid: false, error: 'Release notes must be 1000 characters or fewer.' };
  }

  const versionsCheck = sanitizeAppVersions(body.versions);
  if (!versionsCheck.valid) {
    return { valid: false, error: versionsCheck.error };
  }

  return {
    valid: true,
    data: {
      name,
      slug,
      iconUrl,
      shortDescription,
      fullDescription,
      category,
      screenshots,
      externalUrl,
      version,
      ...(latestReleaseNotes ? { latestReleaseNotes } : {}),
      versions: versionsCheck.versions,
      featured,
      status,
    },
  };
}

function validateAdInput(body: Record<string, unknown>): {
  valid: boolean;
  error?: string;
  data?: Omit<AdRecord, 'id' | 'createdAt' | 'updatedAt'>;
} {
  const rawType = typeof body.adType === 'string' ? body.adType.trim() : '';
  if (rawType !== 'image' && rawType !== 'text' && rawType !== 'both') {
    return { valid: false, error: 'Ad Type must be "image", "text", or "both".' };
  }
  const adType: AdType = rawType;
  const rawImageUrl = typeof body.imageUrl === 'string' ? body.imageUrl.trim() : '';
  const imageUrl = adType === 'text' ? '' : rawImageUrl;
  const textContent = typeof body.textContent === 'string' ? body.textContent.trim() : '';
  const targetUrl = typeof body.targetUrl === 'string' ? body.targetUrl.trim() : '';
  const active = typeof body.active === 'boolean' ? body.active : true;

  if (adType === 'image' || adType === 'both') {
    if (!imageUrl) {
      return { valid: false, error: 'An image upload or Image URL is required for this ad type.' };
    }
    if (!isValidAdImageSource(imageUrl)) {
      return {
        valid: false,
        error: 'Image must be a valid http(s) URL or compressed PNG/JPEG/WEBP/GIF under 750 KB.',
      };
    }
  }

  if (adType === 'text' || adType === 'both') {
    if (!textContent) {
      return { valid: false, error: 'Headline or message text is required for this ad type.' };
    }
  }

  if (textContent.length > 500) {
    return { valid: false, error: 'Ad text content must be 500 characters or fewer.' };
  }

  if (targetUrl && (!isValidHttpUrl(targetUrl) || targetUrl.length > 2048)) {
    return { valid: false, error: 'Target Link must be a valid http(s) URL.' };
  }

  return {
    valid: true,
    data: {
      adType,
      imageUrl,
      textContent,
      targetUrl,
      active,
    },
  };
}

function toIsoString(val: unknown): string {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (val && typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

function mapAppDoc(id: string, data: Record<string, unknown>): AppRecord {
  const rawVersions = Array.isArray(data.versions) ? data.versions : [];
  const versions: AppVersionRecord[] = rawVersions
    .filter((v): v is Record<string, unknown> => Boolean(v && typeof v === 'object'))
    .map((v) => ({
      id: String(v.id || ''),
      version: String(v.version || ''),
      externalUrl: String(v.externalUrl || ''),
      ...(typeof v.releaseNotes === 'string' && v.releaseNotes ? { releaseNotes: v.releaseNotes } : {}),
      releasedAt: toIsoString(v.releasedAt),
    }))
    .filter((v) => v.version && v.externalUrl);

  return {
    id,
    name: String(data.name || ''),
    slug: String(data.slug || id),
    iconUrl: String(data.iconUrl || ''),
    shortDescription: String(data.shortDescription || ''),
    fullDescription: String(data.fullDescription || ''),
    category: String(data.category || ''),
    screenshots: Array.isArray(data.screenshots) ? data.screenshots.map(String) : [],
    externalUrl: String(data.externalUrl || ''),
    version: String(data.version || '1.0.0'),
    ...(typeof data.latestReleaseNotes === 'string' && data.latestReleaseNotes
      ? { latestReleaseNotes: data.latestReleaseNotes }
      : {}),
    versions,
    featured: Boolean(data.featured),
    status: data.status === 'published' ? 'published' : 'draft',
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt || data.createdAt),
  };
}

function handleFirestoreError(res: Response, err: unknown, fallbackMsg: string): void {
  const message = (err as Error)?.message || '';
  if (
    message.includes('Could not load the default credentials') ||
    message.includes('PERMISSION_DENIED') ||
    message.includes('UNAUTHENTICATED')
  ) {
    res.status(500).json({
      error:
        'Firestore Admin permission denied for project nox-2-a3244 in this preview container. Add FIREBASE_SERVICE_ACCOUNT in Secrets or deploy Cloud Functions to nox-2-a3244.',
    });
    return;
  }
  res.status(500).json({ error: fallbackMsg });
}

// ---------- Data Access Layer (100% Real Firestore, Zero Mock Fallback) ----------
async function listApps(): Promise<AppRecord[]> {
  const snap = await adminDb.collection('apps').get();
  return snap.docs
    .map((d) => mapAppDoc(d.id, d.data()))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function listCategories(): Promise<CategoryRecord[]> {
  const snap = await adminDb.collection('categories').get();
  return snap.docs
    .map((d) => {
      const data = d.data();
      return {
        id: d.id,
        name: String(data.name || ''),
        slug: String(data.slug || d.id),
        description: String(data.description || ''),
        order: Number(data.order || 0),
        createdAt: toIsoString(data.createdAt),
        updatedAt: toIsoString(data.updatedAt || data.createdAt),
      };
    })
    .sort((a, b) => a.order - b.order);
}

async function getStoreSettings(): Promise<StoreSettingsRecord> {
  const doc = await adminDb.collection('storeSettings').doc('public').get();
  const data = doc.exists ? doc.data()! : {};
  return {
    storeName: String(data.storeName || 'Nox Studio Store'),
    tagline: String(data.tagline || ''),
    announcementText: String(data.announcementText || ''),
    supportEmail: String(data.supportEmail || ''),
    primaryCtaLabel: String(data.primaryCtaLabel || 'Get App'),
    maintenanceMode: Boolean(data.maintenanceMode),
    featuredLimit: Number(data.featuredLimit || 6),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapAdDoc(id: string, data: Record<string, unknown>): AdRecord {
  const rawType = data.adType;
  const adType: AdType =
    rawType === 'image' || rawType === 'text' || rawType === 'both' ? rawType : 'both';
  return {
    id,
    adType,
    imageUrl: String(data.imageUrl || ''),
    textContent: String(data.textContent || ''),
    targetUrl: String(data.targetUrl || ''),
    active: Boolean(data.active),
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt || data.createdAt),
  };
}

async function listAds(): Promise<AdRecord[]> {
  const snap = await adminDb.collection('ads').get();
  return snap.docs
    .map((d) => mapAdDoc(d.id, d.data()))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

// ---------- Server Bootstrap ----------
async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.secure || req.get('x-forwarded-proto') === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.use(cookieParser());
  const uploadJsonParser = express.json({ limit: '12mb' });
  const defaultJsonParser = express.json({ limit: '2mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/admin/upload-image') {
      uploadJsonParser(req, res, next);
      return;
    }
    defaultJsonParser(req, res, next);
  });
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
    next();
  });
  app.use('/api', verifyOrigin);

  // ---- Google Auth Session Exchange & Logout ----
  app.get('/api/admin/session', (req: Request, res: Response) => {
    const existing = verifySessionToken(req.cookies?.[SESSION_COOKIE_NAME]);
    if (existing && existing.uid && isAllowedAdminEmail(existing.email)) {
      res.json({
        authenticated: true,
        user: {
          uid: existing.uid,
          email: existing.email,
          name: existing.name,
          picture: existing.picture,
        },
        csrfToken: deriveCsrfToken(existing.jti),
        expiresAt: existing.exp,
      });
      return;
    }

    if (existing) {
      clearSessionCookie(res);
    }

    res.json({
      authenticated: false,
      user: null,
      csrfToken: null,
    });
  });

  app.post(
    '/api/admin/session',
    rateLimit('auth', 20, 15 * 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const authHeader = req.get('authorization') || '';
        const bearerToken = authHeader.startsWith('Bearer ')
          ? authHeader.slice(7).trim()
          : '';
        const bodyToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
        const idToken = bodyToken || bearerToken;

        if (!idToken) {
          res.status(401).json({ error: 'Google ID token is required.' });
          return;
        }

        const decoded = await adminAuth.verifyIdToken(idToken);
        if (!decoded.email_verified || !isAllowedAdminEmail(decoded.email)) {
          clearSessionCookie(res);
          res.status(403).json({
            error: 'This Google account is not authorized to access Nox Studio Control.',
          });
          return;
        }

        const now = Date.now();
        const payload: SessionPayload = {
          jti: crypto.randomUUID(),
          uid: decoded.uid,
          email: String(decoded.email || ''),
          name: String(decoded.name || decoded.email || 'Admin User'),
          picture: String(decoded.picture || ''),
          iat: now,
          exp: now + SESSION_TTL_MS,
        };
        const token = signSessionToken(payload);
        setSessionCookie(res, token);
        res.json({
          authenticated: true,
          user: {
            uid: payload.uid,
            email: payload.email,
            name: payload.name,
            picture: payload.picture,
          },
          csrfToken: deriveCsrfToken(payload.jti),
          expiresAt: payload.exp,
        });
      } catch {
        clearSessionCookie(res);
        res.status(401).json({
          error: 'Invalid or expired Google sign-in token. Please sign in again.',
        });
      }
    }
  );

  app.post('/api/admin/logout', (_req: Request, res: Response) => {
    clearSessionCookie(res);
    res.json({ loggedOut: true });
  });

  app.use('/api/admin', requireAdminSession);

  // ---- Applications CRUD (Real Firestore `apps` collection) ----
  app.get('/api/admin/apps', async (_req: Request, res: Response) => {
    try {
      const apps = await listApps();
      res.json({ apps });
    } catch (err) {
      handleFirestoreError(res, err, 'Failed to load applications from Firestore.');
    }
  });

  app.post(
    '/api/admin/apps',
    rateLimit('write', 60, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const validation = validateAppInput(req.body || {});
        if (!validation.valid || !validation.data) {
          res.status(400).json({ error: validation.error });
          return;
        }

        const dup = await adminDb
          .collection('apps')
          .where('slug', '==', validation.data.slug)
          .limit(1)
          .get();
        if (!dup.empty) {
          res.status(409).json({
            error: `An application with slug "${validation.data.slug}" already exists.`,
          });
          return;
        }

        const resolvedIconUrl = await resolveImageUrl(validation.data.iconUrl);
        const resolvedScreenshots = await Promise.all(
          validation.data.screenshots.map((s) => resolveImageUrl(s))
        );
        const normalizedAppData = {
          ...validation.data,
          iconUrl: resolvedIconUrl,
          screenshots: resolvedScreenshots,
        };

        const docRef = adminDb.collection('apps').doc();
        await docRef.set({
          ...normalizedAppData,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });

        const savedSnap = await docRef.get();
        res.status(201).json({
          app: mapAppDoc(docRef.id, savedSnap.data() || normalizedAppData),
        });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to save application to Firestore.');
      }
    }
  );

  app.put(
    '/api/admin/apps/:id',
    rateLimit('write', 60, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const id = String(req.params.id || '').trim();
        if (!isValidDocId(id)) {
          res.status(400).json({ error: 'Valid application ID is required.' });
          return;
        }

        const validation = validateAppInput(req.body || {});
        if (!validation.valid || !validation.data) {
          res.status(400).json({ error: validation.error });
          return;
        }

        const docRef = adminDb.collection('apps').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) {
          res.status(404).json({ error: 'Application not found.' });
          return;
        }

        const dup = await adminDb
          .collection('apps')
          .where('slug', '==', validation.data.slug)
          .limit(2)
          .get();
        if (dup.docs.some((d) => d.id !== id)) {
          res.status(409).json({
            error: `Another application already uses slug "${validation.data.slug}".`,
          });
          return;
        }

        const resolvedIconUrl = await resolveImageUrl(validation.data.iconUrl);
        const resolvedScreenshots = await Promise.all(
          validation.data.screenshots.map((s) => resolveImageUrl(s))
        );
        const normalizedAppData = {
          ...validation.data,
          iconUrl: resolvedIconUrl,
          screenshots: resolvedScreenshots,
        };

        await docRef.update({
          ...normalizedAppData,
          updatedAt: FieldValue.serverTimestamp(),
        });

        const updatedSnap = await docRef.get();
        res.json({
          app: mapAppDoc(id, updatedSnap.data() || normalizedAppData),
        });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to update application in Firestore.');
      }
    }
  );

  app.patch(
    '/api/admin/apps/:id/status',
    rateLimit('write', 60, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const id = String(req.params.id || '').trim();
        if (!isValidDocId(id)) {
          res.status(400).json({ error: 'Valid application ID is required.' });
          return;
        }
        const status = req.body?.status;
        if (status !== 'draft' && status !== 'published') {
          res.status(400).json({ error: 'Status must be "draft" or "published".' });
          return;
        }

        const docRef = adminDb.collection('apps').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) {
          res.status(404).json({ error: 'Application not found.' });
          return;
        }

        await docRef.update({
          status,
          updatedAt: FieldValue.serverTimestamp(),
        });
        const updatedSnap = await docRef.get();
        res.json({
          id,
          status,
          updatedAt: toIsoString(updatedSnap.data()?.updatedAt),
        });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to update publication status in Firestore.');
      }
    }
  );

  app.patch(
    '/api/admin/apps/:id/featured',
    rateLimit('write', 60, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const id = String(req.params.id || '').trim();
        if (!isValidDocId(id)) {
          res.status(400).json({ error: 'Valid application ID is required.' });
          return;
        }
        if (typeof req.body?.featured !== 'boolean') {
          res.status(400).json({ error: 'featured must be a boolean.' });
          return;
        }
        const featured = req.body.featured;

        const docRef = adminDb.collection('apps').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) {
          res.status(404).json({ error: 'Application not found.' });
          return;
        }

        await docRef.update({
          featured,
          updatedAt: FieldValue.serverTimestamp(),
        });
        const updatedSnap = await docRef.get();
        res.json({
          id,
          featured,
          updatedAt: toIsoString(updatedSnap.data()?.updatedAt),
        });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to update featured status in Firestore.');
      }
    }
  );

  app.post(
    '/api/admin/apps/:id/versions',
    rateLimit('write', 60, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const id = String(req.params.id || '').trim();
        if (!isValidDocId(id)) {
          res.status(400).json({ error: 'Valid application ID is required.' });
          return;
        }

        const version = typeof req.body?.version === 'string' ? req.body.version.trim() : '';
        const externalUrl = typeof req.body?.externalUrl === 'string' ? req.body.externalUrl.trim() : '';
        const releaseNotes = typeof req.body?.releaseNotes === 'string' ? req.body.releaseNotes.trim() : '';

        if (version.length < 1 || version.length > 32) {
          res.status(400).json({ error: 'New version number is required (max 32 characters).' });
          return;
        }
        if (!isValidHttpUrl(externalUrl)) {
          res.status(400).json({ error: 'A valid External Download / Access URL is required.' });
          return;
        }
        if (releaseNotes.length > 1000) {
          res.status(400).json({ error: 'Release notes must be 1000 characters or fewer.' });
          return;
        }

        const docRef = adminDb.collection('apps').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) {
          res.status(404).json({ error: 'Application not found.' });
          return;
        }

        const existingData = snap.data() || {};
        const currentApp = mapAppDoc(id, existingData);
        const existingVersions = Array.isArray(currentApp.versions) ? currentApp.versions : [];

        if (
          currentApp.version.toLowerCase() === version.toLowerCase() ||
          existingVersions.some((v) => v.version.toLowerCase() === version.toLowerCase())
        ) {
          res.status(409).json({ error: `Version v${version} already exists for "${currentApp.name}".` });
          return;
        }

        const archivedLatest: AppVersionRecord = {
          id: crypto.randomUUID(),
          version: currentApp.version,
          externalUrl: currentApp.externalUrl,
          ...(currentApp.latestReleaseNotes ? { releaseNotes: currentApp.latestReleaseNotes } : {}),
          releasedAt: currentApp.updatedAt || currentApp.createdAt || new Date().toISOString(),
        };

        const nextVersions = [archivedLatest, ...existingVersions].slice(0, 50);

        await docRef.update({
          version,
          externalUrl,
          latestReleaseNotes: releaseNotes,
          versions: nextVersions,
          updatedAt: FieldValue.serverTimestamp(),
        });

        const updatedSnap = await docRef.get();
        res.status(201).json({
          app: mapAppDoc(id, updatedSnap.data() || {}),
        });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to add new version in Firestore.');
      }
    }
  );

  app.delete(
    '/api/admin/apps/:id',
    rateLimit('write', 40, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const id = String(req.params.id || '').trim();
        if (!isValidDocId(id)) {
          res.status(400).json({ error: 'Valid application ID is required.' });
          return;
        }
        const docRef = adminDb.collection('apps').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) {
          res.status(404).json({ error: 'Application not found.' });
          return;
        }
        await docRef.delete();
        res.json({ deleted: true, id });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to delete application from Firestore.');
      }
    }
  );

  // ---- Categories CRUD ----
  app.get('/api/admin/categories', async (_req: Request, res: Response) => {
    try {
      const categories = await listCategories();
      res.json({ categories });
    } catch (err) {
      handleFirestoreError(res, err, 'Failed to load categories from Firestore.');
    }
  });

  app.post(
    '/api/admin/categories',
    rateLimit('write', 40, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
        const order = Number.isFinite(Number(req.body?.order)) ? Number(req.body.order) : 0;
        const slug = slugify(typeof req.body?.slug === 'string' && req.body.slug.trim() ? req.body.slug : name);

        if (name.length < 2 || name.length > 50 || !slug) {
          res.status(400).json({ error: 'Valid category name and slug are required.' });
          return;
        }

        const existing = await listCategories();
        if (existing.some((c) => c.slug === slug || c.name.toLowerCase() === name.toLowerCase())) {
          res.status(409).json({ error: 'A category with that name or slug already exists.' });
          return;
        }

        const docRef = adminDb.collection('categories').doc();
        await docRef.set({
          name,
          slug,
          description,
          order,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        const savedSnap = await docRef.get();
        const data = savedSnap.data() || {};
        res.status(201).json({
          category: {
            id: docRef.id,
            name,
            slug,
            description,
            order,
            createdAt: toIsoString(data.createdAt),
            updatedAt: toIsoString(data.updatedAt),
          },
        });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to create category in Firestore.');
      }
    }
  );

  app.put(
    '/api/admin/categories/:id',
    rateLimit('write', 40, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const id = String(req.params.id || '').trim();
        if (!isValidDocId(id)) {
          res.status(400).json({ error: 'Valid category ID is required.' });
          return;
        }
        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
        const order = Number.isFinite(Number(req.body?.order)) ? Number(req.body.order) : 0;
        const slug = slugify(typeof req.body?.slug === 'string' && req.body.slug.trim() ? req.body.slug : name);

        if (name.length < 2 || name.length > 50 || !slug) {
          res.status(400).json({ error: 'Valid category name and slug are required.' });
          return;
        }

        const docRef = adminDb.collection('categories').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) {
          res.status(404).json({ error: 'Category not found.' });
          return;
        }

        const existing = await listCategories();
        if (existing.some((c) => c.id !== id && (c.slug === slug || c.name.toLowerCase() === name.toLowerCase()))) {
          res.status(409).json({ error: 'Another category already uses that name or slug.' });
          return;
        }

        await docRef.update({
          name,
          slug,
          description,
          order,
          updatedAt: FieldValue.serverTimestamp(),
        });
        const updatedSnap = await docRef.get();
        const data = updatedSnap.data() || {};
        res.json({
          category: {
            id,
            name,
            slug,
            description,
            order,
            createdAt: toIsoString(data.createdAt),
            updatedAt: toIsoString(data.updatedAt),
          },
        });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to update category in Firestore.');
      }
    }
  );

  app.delete(
    '/api/admin/categories/:id',
    rateLimit('write', 40, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const id = String(req.params.id || '').trim();
        if (!isValidDocId(id)) {
          res.status(400).json({ error: 'Valid category ID is required.' });
          return;
        }
        const docRef = adminDb.collection('categories').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) {
          res.status(404).json({ error: 'Category not found.' });
          return;
        }
        await docRef.delete();
        res.json({ deleted: true, id });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to delete category from Firestore.');
      }
    }
  );

  // ---- Store Settings ----
  app.get('/api/admin/settings', async (_req: Request, res: Response) => {
    try {
      const settings = await getStoreSettings();
      res.json({ settings });
    } catch (err) {
      handleFirestoreError(res, err, 'Failed to load store settings from Firestore.');
    }
  });

  app.put(
    '/api/admin/settings',
    rateLimit('write', 30, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const storeName = typeof req.body?.storeName === 'string' ? req.body.storeName.trim() : '';
        const tagline = typeof req.body?.tagline === 'string' ? req.body.tagline.trim() : '';
        const announcementText = typeof req.body?.announcementText === 'string' ? req.body.announcementText.trim() : '';
        const supportEmail = typeof req.body?.supportEmail === 'string' ? req.body.supportEmail.trim() : '';
        const primaryCtaLabel = typeof req.body?.primaryCtaLabel === 'string' ? req.body.primaryCtaLabel.trim() : 'Get App';
        const maintenanceMode = Boolean(req.body?.maintenanceMode);
        const featuredLimit = Math.min(24, Math.max(1, Number(req.body?.featuredLimit) || 6));

        if (storeName.length < 2 || storeName.length > 80) {
          res.status(400).json({ error: 'Store name must be between 2 and 80 characters.' });
          return;
        }
        if (supportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail)) {
          res.status(400).json({ error: 'Support email must be a valid email address.' });
          return;
        }

        const docRef = adminDb.collection('storeSettings').doc('public');
        await docRef.set(
          {
            storeName,
            tagline,
            announcementText,
            supportEmail,
            primaryCtaLabel,
            maintenanceMode,
            featuredLimit,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        const saved = await getStoreSettings();
        res.json({ settings: saved });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to save store settings to Firestore.');
      }
    }
  );

  // ---- Ads & Promotions CRUD ----
  app.get('/api/admin/ads', async (_req: Request, res: Response) => {
    try {
      const ads = await listAds();
      res.json({ ads });
    } catch (err) {
      handleFirestoreError(res, err, 'Failed to load ads from Firestore.');
    }
  });

  app.post(
    '/api/admin/ads',
    rateLimit('write', 40, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const validation = validateAdInput(req.body || {});
        if (!validation.valid || !validation.data) {
          res.status(400).json({ error: validation.error });
          return;
        }

        const resolvedImageUrl =
          validation.data.imageUrl && !validation.data.imageUrl.startsWith('data:')
            ? await resolveImageUrl(validation.data.imageUrl)
            : validation.data.imageUrl;

        const docData = {
          ...validation.data,
          imageUrl: resolvedImageUrl,
        };

        const docRef = adminDb.collection('ads').doc();
        await docRef.set({
          ...docData,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });

        const savedSnap = await docRef.get();
        res.status(201).json({
          ad: mapAdDoc(docRef.id, savedSnap.data() || docData),
        });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to publish ad to Firestore.');
      }
    }
  );

  app.put(
    '/api/admin/ads/:id',
    rateLimit('write', 40, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const id = String(req.params.id || '').trim();
        if (!isValidDocId(id)) {
          res.status(400).json({ error: 'Valid ad ID is required.' });
          return;
        }

        const validation = validateAdInput(req.body || {});
        if (!validation.valid || !validation.data) {
          res.status(400).json({ error: validation.error });
          return;
        }

        const docRef = adminDb.collection('ads').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) {
          res.status(404).json({ error: 'Ad not found.' });
          return;
        }

        const resolvedImageUrl =
          validation.data.imageUrl && !validation.data.imageUrl.startsWith('data:')
            ? await resolveImageUrl(validation.data.imageUrl)
            : validation.data.imageUrl;

        const docData = {
          ...validation.data,
          imageUrl: resolvedImageUrl,
        };

        await docRef.update({
          ...docData,
          updatedAt: FieldValue.serverTimestamp(),
        });

        const updatedSnap = await docRef.get();
        res.json({
          ad: mapAdDoc(id, updatedSnap.data() || docData),
        });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to update ad in Firestore.');
      }
    }
  );

  app.patch(
    '/api/admin/ads/:id/active',
    rateLimit('write', 60, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const id = String(req.params.id || '').trim();
        if (!isValidDocId(id)) {
          res.status(400).json({ error: 'Valid ad ID is required.' });
          return;
        }
        if (typeof req.body?.active !== 'boolean') {
          res.status(400).json({ error: 'active must be a boolean.' });
          return;
        }
        const active = req.body.active;

        const docRef = adminDb.collection('ads').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) {
          res.status(404).json({ error: 'Ad not found.' });
          return;
        }

        await docRef.update({
          active,
          updatedAt: FieldValue.serverTimestamp(),
        });
        const updatedSnap = await docRef.get();
        res.json({
          id,
          active,
          updatedAt: toIsoString(updatedSnap.data()?.updatedAt),
        });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to toggle ad status in Firestore.');
      }
    }
  );

  app.delete(
    '/api/admin/ads/:id',
    rateLimit('write', 40, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const id = String(req.params.id || '').trim();
        if (!isValidDocId(id)) {
          res.status(400).json({ error: 'Valid ad ID is required.' });
          return;
        }
        const docRef = adminDb.collection('ads').doc(id);
        const snap = await docRef.get();
        if (!snap.exists) {
          res.status(404).json({ error: 'Ad not found.' });
          return;
        }
        await docRef.delete();
        res.json({ deleted: true, id });
      } catch (err) {
        handleFirestoreError(res, err, 'Failed to delete ad from Firestore.');
      }
    }
  );

  // ---- Telegram Image Upload / Photo Proxy ----
  app.get('/uploads/:filename', (req: Request, res: Response) => {
    const filename = path.basename(String(req.params.filename || ''));
    const match = filename.match(/^[a-f0-9-]+\.(png|jpg|webp|gif)$/i);
    if (!match) {
      res.status(404).end();
      return;
    }
    const resolved = path.resolve(UPLOADS_DIR, filename);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).end();
      return;
    }
    const ext = match[1].toLowerCase();
    const mimeMap: Record<string, string> = {
      png: 'image/png',
      jpg: 'image/jpeg',
      webp: 'image/webp',
      gif: 'image/gif',
    };
    res.setHeader('Content-Type', mimeMap[ext] || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(resolved);
  });

  app.post(
    '/api/admin/resolve-image-url',
    rateLimit('resolve', 60, 5 * 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
        if (!rawUrl) {
          res.status(400).json({ error: 'Image URL is required.' });
          return;
        }
        const resolvedUrl = await resolveImageUrl(rawUrl);
        res.json({ url: resolvedUrl });
      } catch (err) {
        const msg = (err as Error)?.message || '';
        if (
          msg.includes('Invalid') ||
          msg.includes('permitted') ||
          msg.includes('restricted')
        ) {
          res.status(400).json({ error: msg });
          return;
        }
        res.status(500).json({ error: 'Failed to resolve image URL.' });
      }
    }
  );

  app.post(
    '/api/admin/upload-image',
    rateLimit('upload', 30, 5 * 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const rawImage = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64.trim() : '';
        const name = typeof req.body?.name === 'string'
          ? req.body.name.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60)
          : 'nox_asset';

        const base64Clean = rawImage.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
        if (!base64Clean || !/^[A-Za-z0-9+/=]+$/.test(base64Clean)) {
          res.status(400).json({ error: 'Invalid image payload. Supported formats: PNG, JPEG, WEBP, GIF.' });
          return;
        }

        const imageBuffer = Buffer.from(base64Clean, 'base64');
        if (imageBuffer.length > 3.5 * 1024 * 1024) {
          res.status(413).json({ error: 'Image size exceeds the 3.5 MB limit.' });
          return;
        }

        const detected = detectImageFormat(imageBuffer);
        if (!detected) {
          res.status(400).json({ error: 'Unsupported or corrupted image file. Use PNG, JPEG, WEBP, or GIF.' });
          return;
        }

        const telegramBotToken = (process.env.TELEGRAM_BOT_TOKEN || '')
          .trim()
          .replace(/^["']|["']$/g, '');
        const telegramChannelId = (process.env.TELEGRAM_CHANNEL_ID || '')
          .trim()
          .replace(/^["']|["']$/g, '');
        if (!telegramBotToken || !telegramChannelId) {
          res.status(500).json({
            error:
              'Telegram upload is not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHANNEL_ID in the server environment.',
          });
          return;
        }

        const safeName = name || 'nox_asset';
        const formBody = new FormData();
        formBody.append('chat_id', telegramChannelId);
        formBody.append(
          'photo',
          new Blob([new Uint8Array(imageBuffer)], { type: detected.mime }),
          `${safeName}.${detected.ext}`
        );
        formBody.append('caption', `Nox Studio Store upload: ${safeName}`);

        const upstream = await fetch(
          `https://api.telegram.org/bot${telegramBotToken}/sendPhoto`,
          {
            method: 'POST',
            body: formBody,
            signal: AbortSignal.timeout(25000),
          }
        );

        const payload = (await upstream.json().catch(() => null)) as {
          ok?: boolean;
          result?: {
            photo?: Array<{ file_id?: string; file_size?: number }>;
          };
        } | null;

        const photos = Array.isArray(payload?.result?.photo) ? payload.result.photo : [];
        const largest = photos.reduce<{ file_id?: string; file_size?: number } | null>(
          (best, photo) => {
            if (!photo?.file_id) return best;
            if (!best) return photo;
            return (photo.file_size || 0) >= (best.file_size || 0) ? photo : best;
          },
          null
        );

        if (
          !upstream.ok ||
          !payload?.ok ||
          !largest?.file_id ||
          !/^[A-Za-z0-9_-]+$/.test(largest.file_id)
        ) {
          res.status(502).json({ error: 'Telegram upload failed. Please try again.' });
          return;
        }

        res.json({ url: `/api/photo/${largest.file_id}`, storage: 'telegram' });
      } catch {
        res.status(500).json({ error: 'Image upload request failed.' });
      }
    }
  );

  // Public proxy for Telegram-stored images: GET /api/photo/:fileId
  app.get(
    '/api/photo/:fileId',
    rateLimit('photo', 300, 60 * 1000),
    async (req: Request, res: Response) => {
      try {
        const fileId = String(req.params.fileId || '').trim();
        if (!fileId || fileId.length > 256 || !/^[A-Za-z0-9_-]+$/.test(fileId)) {
          res.status(400).json({ error: 'Invalid photo id.' });
          return;
        }
        const telegramBotToken = (process.env.TELEGRAM_BOT_TOKEN || '')
          .trim()
          .replace(/^["']|["']$/g, '');
        if (!telegramBotToken) {
          res.status(500).json({ error: 'Telegram photo proxy is not configured.' });
          return;
        }
        const metaResp = await fetch(
          `https://api.telegram.org/bot${telegramBotToken}/getFile?file_id=${encodeURIComponent(fileId)}`,
          { signal: AbortSignal.timeout(15000) }
        );
        const meta = (await metaResp.json().catch(() => null)) as {
          ok?: boolean;
          result?: { file_path?: string };
        } | null;
        const filePath = meta?.result?.file_path;
        if (!metaResp.ok || !meta?.ok || !filePath || filePath.includes('..')) {
          res.status(404).json({ error: 'Photo not found.' });
          return;
        }
        const upstream = await fetch(
          `https://api.telegram.org/file/bot${telegramBotToken}/${filePath.replace(/^\/+/, '')}`,
          { signal: AbortSignal.timeout(25000) }
        );
        if (!upstream.ok || !upstream.body) {
          await upstream.body?.cancel().catch(() => {});
          res.status(502).json({ error: 'Photo is unavailable right now.' });
          return;
        }
        const ext = (filePath.split('.').pop() || '').toLowerCase();
        const mimeMap: Record<string, string> = {
          png: 'image/png',
          jpg: 'image/jpeg',
          jpeg: 'image/jpeg',
          webp: 'image/webp',
          gif: 'image/gif',
        };
        const upstreamType = (upstream.headers.get('content-type') || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        const buffer = Buffer.from(await upstream.arrayBuffer());
        res.setHeader(
          'Content-Type',
          mimeMap[ext] ||
            (upstreamType.startsWith('image/') ? upstreamType : 'image/jpeg')
        );
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('Content-Length', String(buffer.length));
        res.status(200).send(buffer);
      } catch {
        if (!res.headersSent) {
          res.status(502).json({ error: 'Photo is unavailable right now.' });
        } else {
          res.end();
        }
      }
    }
  );

  // ---- Same-Page App Download Endpoints (Public, SSRF-Protected) ----
  app.get(
    '/api/download/prepare',
    rateLimit('download_prepare', 60, 60 * 1000),
    async (req: Request, res: Response) => {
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
          await result.response.body?.cancel().catch(() => {});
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
        const msg = (err as Error)?.message || 'Unable to prepare download.';
        if (
          msg.includes('Invalid') ||
          msg.includes('permitted') ||
          msg.includes('restricted')
        ) {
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
    }
  );

  const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024; // 512 MB safety cap

  app.get(
    '/api/download',
    rateLimit('download_stream', 60, 60 * 1000),
    async (req: Request, res: Response) => {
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

        const result = await resolveDirectDownloadTarget(rawUrl, 300000);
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
            res.status(502).json({ error: 'Download stream interrupted.' });
          } else {
            res.end();
          }
        });
        nodeStream.pipe(res);
      } catch (err) {
        const msg = (err as Error)?.message || 'Download failed.';
        if (!res.headersSent) {
          res.status(400).json({ error: msg });
        }
      }
    }
  );

  // Guarantee JSON responses for unknown /api routes and JSON parse errors (never HTML)
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use('/api', (err: { type?: string; status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    if (err && err.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request payload exceeds the allowed size limit.' });
      return;
    }
    if (err && err.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    res.status(err?.status || 500).json({ error: 'Internal server error.' });
  });

  // ---- Vite Dev / Static Prod Serving ----
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        dotfiles: 'deny',
        etag: true,
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`) && !filePath.includes(`${path.sep}aistudio${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (!fs.existsSync(indexHtml)) {
        res.status(503).send('Application build not found.');
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtml);
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Nox Studio Control server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Nox Studio Control server:', err);
  process.exit(1);
});

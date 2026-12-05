const crypto = require('crypto');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');

const SESSION_COOKIE_NAME = '__session';
const SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

let cachedSigningSecret = null;

/**
 * Resolve or lazily initialize an HMAC signing key in Firestore `adminConfig/sessionKey`.
 * Runs under Cloud Functions Application Default Credentials; denied to public clients by firestore.rules.
 * @returns {Promise<string>}
 */
async function getSessionSigningSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim()) {
    return process.env.SESSION_SECRET.trim();
  }
  if (cachedSigningSecret) return cachedSigningSecret;

  const db = getFirestore();
  const ref = db.collection('adminConfig').doc('sessionKey');
  const secret = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists && typeof snap.data()?.key === 'string') {
      return snap.data().key;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    tx.set(ref, { key: generated, createdAt: Timestamp.now() });
    return generated;
  });

  cachedSigningSecret = secret;
  return secret;
}

/**
 * @param {string} sessionJti
 * @param {string} secret
 * @returns {string}
 */
function deriveCsrfToken(sessionJti, secret) {
  return crypto
    .createHmac('sha256', secret)
    .update(`csrf:${sessionJti}`)
    .digest('base64url');
}

/**
 * @param {{ jti: string, iat: number, exp: number }} payload
 * @param {string} secret
 * @returns {string}
 */
function signSessionToken(payload, secret) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

/**
 * @param {string | undefined} token
 * @param {string} secret
 * @returns {{ jti: string, iat: number, exp: number } | null}
 */
function verifySessionSignature(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || !payload.jti || !payload.uid || !payload.exp || Date.now() > payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

const DEFAULT_ADMIN_EMAILS = ['sortspagla@gmail.com'];

function isAllowedAdminEmail(email) {
  if (!email) return false;
  const raw = process.env.ADMIN_ALLOWED_EMAILS ? process.env.ADMIN_ALLOWED_EMAILS.trim() : '';
  const parsed = raw
    ? raw
        .split(',')
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean)
    : DEFAULT_ADMIN_EMAILS;
  const allowed = parsed.length > 0 ? parsed : DEFAULT_ADMIN_EMAILS;
  return allowed.includes(String(email).trim().toLowerCase());
}

const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: '/',
};

function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS);
}

/**
 * Inspect existing __session cookie and return session state without minting an anonymous session.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
async function handleSessionIssue(req, res) {
  try {
    const secret = await getSessionSigningSecret();
    const existing = verifySessionSignature(req.cookies?.[SESSION_COOKIE_NAME], secret);
    if (existing && existing.uid && isAllowedAdminEmail(existing.email)) {
      res.json({
        authenticated: true,
        user: {
          uid: existing.uid,
          email: existing.email || '',
          name: existing.name || existing.email || 'Admin User',
          picture: existing.picture || '',
        },
        csrfToken: deriveCsrfToken(existing.jti, secret),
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
  } catch {
    res.status(500).json({ error: 'Unable to check admin session.' });
  }
}

/**
 * Verify Firebase Google ID token and issue an HttpOnly __session cookie + CSRF token.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
async function handleSessionCreate(req, res) {
  try {
    const authHeader = req.get('authorization') || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const bodyToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
    const idToken = bodyToken || bearerToken;

    if (!idToken) {
      res.status(401).json({ error: 'Google ID token is required.' });
      return;
    }

    const decoded = await getAuth().verifyIdToken(idToken);
    if (!decoded.email_verified || !isAllowedAdminEmail(decoded.email)) {
      clearSessionCookie(res);
      res.status(403).json({ error: 'This Google account is not authorized for Nox Studio Control.' });
      return;
    }

    const secret = await getSessionSigningSecret();
    const now = Date.now();
    const payload = {
      jti: crypto.randomUUID(),
      uid: decoded.uid,
      email: String(decoded.email || ''),
      name: String(decoded.name || decoded.email || 'Admin User'),
      picture: String(decoded.picture || ''),
      iat: now,
      exp: now + SESSION_TTL_MS,
    };
    const token = signSessionToken(payload, secret);
    res.cookie(SESSION_COOKIE_NAME, token, {
      ...SESSION_COOKIE_OPTIONS,
      maxAge: SESSION_TTL_MS,
    });
    res.json({
      authenticated: true,
      user: {
        uid: payload.uid,
        email: payload.email,
        name: payload.name,
        picture: payload.picture,
      },
      csrfToken: deriveCsrfToken(payload.jti, secret),
      expiresAt: payload.exp,
    });
  } catch {
    clearSessionCookie(res);
    res.status(401).json({ error: 'Invalid or expired Google sign-in token.' });
  }
}

/**
 * Clear __session cookie on logout.
 * @param {import('express').Request} _req
 * @param {import('express').Response} res
 */
function handleLogout(_req, res) {
  clearSessionCookie(res);
  res.json({ loggedOut: true });
}

/**
 * Validate same-origin and custom XMLHttpRequest header on mutating requests.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function verifyOriginAndHeaders(req, res, next) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  if (req.get('sec-fetch-site') === 'cross-site') {
    res.status(403).json({ error: 'Cross-site request blocked.' });
    return;
  }

  const forwardedHost = req.get('x-forwarded-host') || req.get('x-fh-requested-host');
  const host = (forwardedHost || req.get('host') || '').split(',')[0].trim().toLowerCase();
  const origin = req.get('origin');
  const referer = req.get('referer');

  let sourceHost = '';
  if (origin) {
    try {
      sourceHost = new URL(origin).host.toLowerCase();
    } catch {
      res.status(403).json({ error: 'Invalid Origin header.' });
      return;
    }
  } else if (referer) {
    try {
      sourceHost = new URL(referer).host.toLowerCase();
    } catch {
      res.status(403).json({ error: 'Invalid Referer header.' });
      return;
    }
  }

  if (sourceHost && host && sourceHost !== host) {
    res.status(403).json({ error: 'Cross-origin request blocked.' });
    return;
  }

  if (req.get('x-requested-with') !== 'XMLHttpRequest') {
    res.status(403).json({ error: 'Missing required security header.' });
    return;
  }

  next();
}

/**
 * Verify signed __session cookie and session-bound X-CSRF-Token on every mutation.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
async function requireAdminSession(req, res, next) {
  try {
    const secret = await getSessionSigningSecret();
    const token = req.cookies?.[SESSION_COOKIE_NAME];
    const session = verifySessionSignature(token, secret);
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
    const expectedCsrf = deriveCsrfToken(session.jti, secret);
    const a = Buffer.from(providedCsrf);
    const b = Buffer.from(expectedCsrf);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(403).json({ error: 'Invalid or missing CSRF token.' });
      return;
    }

    next();
  } catch {
    res.status(500).json({ error: 'Session verification failed.' });
  }
}

const fallbackRateBuckets = new Map();

function checkInMemoryRateLimit(key, maxRequests, windowMs) {
  const now = Date.now();
  if (fallbackRateBuckets.size > 2000) {
    for (const [k, v] of fallbackRateBuckets.entries()) {
      if (now > v.resetAt) fallbackRateBuckets.delete(k);
    }
  }
  const bucket = fallbackRateBuckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    fallbackRateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (bucket.count >= maxRequests) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }
  bucket.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

/**
 * Firestore-backed distributed rate limiter for Cloud Functions with in-memory fallback.
 * @param {string} prefix
 * @param {number} maxRequests
 * @param {number} windowMs
 */
function createRateLimiter(prefix, maxRequests, windowMs) {
  return async (req, res, next) => {
    const rawIp = req.ip || req.get('x-forwarded-for') || 'unknown';
    const ipHash = crypto.createHash('sha256').update(`${prefix}:${rawIp}`).digest('hex').slice(0, 32);
    try {
      const db = getFirestore();
      const ref = db.collection('rateLimits').doc(ipHash);
      const now = Date.now();

      const result = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.exists ? snap.data() : null;
        if (!data || now > data.resetAt) {
          tx.set(ref, {
            count: 1,
            resetAt: now + windowMs,
            updatedAt: Timestamp.now(),
          });
          return { allowed: true, retryAfterSec: 0 };
        }
        if (data.count >= maxRequests) {
          const retryAfterSec = Math.max(1, Math.ceil((data.resetAt - now) / 1000));
          return { allowed: false, retryAfterSec };
        }
        tx.update(ref, {
          count: data.count + 1,
          updatedAt: Timestamp.now(),
        });
        return { allowed: true, retryAfterSec: 0 };
      });

      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSec));
        res.status(429).json({
          error: `Too many attempts. Retry in ${result.retryAfterSec} seconds.`,
        });
        return;
      }
      next();
    } catch {
      const fallback = checkInMemoryRateLimit(ipHash, maxRequests, windowMs);
      if (!fallback.allowed) {
        res.setHeader('Retry-After', String(fallback.retryAfterSec));
        res.status(429).json({
          error: `Too many attempts. Retry in ${fallback.retryAfterSec} seconds.`,
        });
        return;
      }
      next();
    }
  };
}

module.exports = {
  handleSessionIssue,
  handleSessionCreate,
  handleLogout,
  verifyOriginAndHeaders,
  requireAdminSession,
  createRateLimiter,
};

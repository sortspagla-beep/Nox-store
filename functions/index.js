const express = require('express');
const cookieParser = require('cookie-parser');
const { initializeApp, getApps } = require('firebase-admin/app');
const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');

const {
  handleSessionIssue,
  handleSessionCreate,
  handleLogout,
  verifyOriginAndHeaders,
  requireAdminSession,
  createRateLimiter,
} = require('./middleware');
const { createAdminRouter } = require('./adminApps');
const { createImageUploadRouter, createPhotoProxyRouter } = require('./imageUpload');
const { createDownloadRouter } = require('./download');

if (getApps().length === 0) {
  // Uses Cloud Functions runtime Application Default Credentials automatically.
  initializeApp();
}

const TELEGRAM_BOT_TOKEN = defineSecret('TELEGRAM_BOT_TOKEN');
const TELEGRAM_CHANNEL_ID = defineSecret('TELEGRAM_CHANNEL_ID');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(cookieParser());

const uploadJsonParser = express.json({ limit: '12mb' });
const defaultJsonParser = express.json({ limit: '2mb' });
app.use((req, res, next) => {
  if (req.path.endsWith('/admin/upload-image')) {
    uploadJsonParser(req, res, next);
    return;
  }
  defaultJsonParser(req, res, next);
});

app.use((req, res, next) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.secure || req.get('x-forwarded-proto') === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

const apiRouter = express.Router();
apiRouter.use(verifyOriginAndHeaders);
apiRouter.use('/download', createRateLimiter('download', 60, 60 * 1000), createDownloadRouter());
// Public Telegram photo proxy (must stay before admin session auth)
apiRouter.use(
  '/photo',
  createRateLimiter('photo', 300, 60 * 1000),
  createPhotoProxyRouter({
    getTelegramBotToken: () => TELEGRAM_BOT_TOKEN.value(),
  })
);
apiRouter.get('/admin/session', handleSessionIssue);
apiRouter.post('/admin/session', createRateLimiter('session', 20, 15 * 60 * 1000), handleSessionCreate);
apiRouter.post('/admin/logout', handleLogout);
apiRouter.use('/admin', requireAdminSession);
apiRouter.use('/admin', createAdminRouter());
apiRouter.use(
  '/admin',
  createImageUploadRouter({
    getTelegramBotToken: () => TELEGRAM_BOT_TOKEN.value(),
    getTelegramChannelId: () => TELEGRAM_CHANNEL_ID.value(),
  })
);

// Support both Firebase Hosting rewrites (/api/admin/...) and direct Cloud Function URL (/admin/...)
app.use('/api', apiRouter);
app.use('/', apiRouter);

// Guarantee JSON 404 for unknown API paths (never HTML)
app.use((_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Guarantee JSON error responses for malformed JSON, oversized payloads, or unexpected errors
app.use((err, _req, res, _next) => {
  if (err && err.type === 'entity.too.large') {
    res.status(413).json({ error: 'Request payload exceeds the allowed size limit.' });
    return;
  }
  if (err && err.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Invalid JSON request body.' });
    return;
  }
  console.error('Unhandled Cloud Function API error:', err);
  res.status(err?.status || 500).json({ error: 'Internal server error.' });
});

exports.api = onRequest(
  {
    region: 'us-central1',
    memory: '256MiB',
    timeoutSeconds: 30,
    maxInstances: 10,
    secrets: [TELEGRAM_BOT_TOKEN, TELEGRAM_CHANNEL_ID],
  },
  app
);

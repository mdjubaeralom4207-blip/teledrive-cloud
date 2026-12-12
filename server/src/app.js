const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const {
  PORT,
  APP_URL,
  NODE_ENV,
  APK_VERSION,
  APK_RELEASES_URL,
  APK_DOWNLOAD_URL,
} = require('./config');
const { initDb, getDb } = require('./db');
const { renderSeoHtml } = require('./seo');

const authRoutes = require('./routes/auth');
const folderRoutes = require('./routes/folders');
const fileRoutes = require('./routes/files');
const streamRoutes = require('./routes/stream');
const shareRoutes = require('./routes/share');
const accountRoutes = require('./routes/account');

const app = express();

const allowedOrigins = new Set([
  'https://teledrive-cloud.onrender.com',
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
]);

if (APP_URL) {
  try {
    allowedOrigins.add(new URL(APP_URL).origin);
  } catch {
    // ignore malformed APP_URL
  }
}

if (process.env.VERCEL_URL) {
  allowedOrigins.add(`https://${process.env.VERCEL_URL}`);
}

if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
  allowedOrigins.add(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`);
}

if (NODE_ENV !== 'production') {
  allowedOrigins.add('http://localhost:5173');
  allowedOrigins.add('http://127.0.0.1:5173');
  allowedOrigins.add(`http://localhost:${PORT}`);
}

app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});
app.use(
  cors((req, cb) => {
    const origin = req.headers.origin;
    if (!origin) return cb(null, { origin: true, credentials: true });
    const reqHost = req.headers['x-forwarded-host'] || req.headers.host;
    const reqProto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const sameOrigin = reqHost ? `${reqProto}://${reqHost}` : null;
    if (allowedOrigins.has(origin) || (sameOrigin && origin === sameOrigin)) {
      return cb(null, { origin: true, credentials: true });
    }
    return cb(null, { origin: false, credentials: true });
  })
);
app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', async (req, res) => {
  try {
    const db = getDb();
    await db.execute('SELECT 1');
    res.json({ ok: true, db: 'connected', service: 'TeleDrive Cloud' });
  } catch (err) {
    res.status(500).json({ ok: false, db: 'error', error: err.message });
  }
});

app.get('/api/apk/info', (req, res) => {
  res.json({
    version: APK_VERSION,
    downloadUrl: APK_DOWNLOAD_URL,
    releasesUrl: APK_RELEASES_URL,
  });
});

app.get('/api/apk/download', (req, res) => {
  res.redirect(302, APK_DOWNLOAD_URL);
});

app.use('/api/auth', authRoutes);
app.use('/api/folders', folderRoutes);
app.use('/api/files', fileRoutes);
app.use('/api', streamRoutes);
app.use('/api/share', shareRoutes);
app.use('/api/account', accountRoutes);

// Serve built React frontend in local production / Docker / Render mode (Vercel CDN serves client/dist directly)
if (!process.env.VERCEL) {
  const clientDist = path.resolve(__dirname, '../../client/dist');
  if (fs.existsSync(clientDist)) {
    const indexHtmlPath = path.join(clientDist, 'index.html');
    let indexHtmlTemplate = null;
    if (fs.existsSync(indexHtmlPath)) {
      indexHtmlTemplate = fs.readFileSync(indexHtmlPath, 'utf8');
    }

    // index: false so "/" and SPA routes receive per-route SEO meta tags while static assets
    // (google verification html, robots.txt, sitemap.xml, og-image.png, /assets/*) serve directly.
    app.use(express.static(clientDist, { index: false }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      if (!indexHtmlTemplate && fs.existsSync(indexHtmlPath)) {
        indexHtmlTemplate = fs.readFileSync(indexHtmlPath, 'utf8');
      }
      if (!indexHtmlTemplate) {
        return res.sendFile(indexHtmlPath);
      }
      const html = renderSeoHtml(indexHtmlTemplate, req.path, APP_URL);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    });
  }
}

let dbReadyPromise = null;
function ensureDbReady() {
  if (!dbReadyPromise) {
    dbReadyPromise = initDb().catch((err) => {
      dbReadyPromise = null;
      throw err;
    });
  }
  return dbReadyPromise;
}

module.exports = { app, ensureDbReady };

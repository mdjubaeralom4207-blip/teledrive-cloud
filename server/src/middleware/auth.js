const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../config');
const { getDb } = require('../db');

function signUserToken(user) {
  return jwt.sign({ sub: user.id, email: user.email }, JWT_SECRET, { expiresIn: '30d' });
}

const IS_SECURE_COOKIE =
  process.env.NODE_ENV === 'production' ||
  Boolean(process.env.VERCEL) ||
  Boolean(process.env.APP_URL?.startsWith('https://'));

function setAuthCookie(res, token) {
  res.cookie('td_token', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: IS_SECURE_COOKIE,
    maxAge: 30 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

function clearAuthCookie(res) {
  res.clearCookie('td_token', {
    httpOnly: true,
    sameSite: 'lax',
    secure: IS_SECURE_COOKIE,
    path: '/',
  });
}

function extractToken(req) {
  if (req.cookies?.td_token) return req.cookies.td_token;
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  if (req.query?.token) return String(req.query.token);
  return null;
}

const USER_CACHE_TTL_MS = 30 * 1000;
const userCache = new Map(); // userId -> { user, expiresAt }

function invalidateUserCache(userId) {
  if (userId != null) {
    userCache.delete(String(userId));
  }
}

async function resolveUserFromRequest(req) {
  const token = extractToken(req);
  if (!token) return null;
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const cacheKey = String(payload.sub);
    const cached = userCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.user;
    }
    const db = getDb();
    const result = await db.execute({
      sql: 'SELECT id, full_name, email, email_verified, totp_enabled, tg_username, tg_phone, tg_connected_at, tg_storage_chat_id, tg_storage_chat_title, created_at FROM users WHERE id = ?',
      args: [payload.sub],
    });
    const user = result.rows[0] || null;
    if (user) {
      userCache.set(cacheKey, { user, expiresAt: Date.now() + USER_CACHE_TTL_MS });
    }
    return user;
  } catch {
    return null;
  }
}

async function requireAuth(req, res, next) {
  const user = await resolveUserFromRequest(req);
  if (!user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  req.user = user;
  next();
}

async function optionalAuth(req, res, next) {
  req.user = await resolveUserFromRequest(req);
  next();
}

module.exports = {
  signUserToken,
  setAuthCookie,
  clearAuthCookie,
  invalidateUserCache,
  requireAuth,
  optionalAuth,
};

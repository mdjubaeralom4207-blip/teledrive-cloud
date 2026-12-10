const express = require('express');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { NODE_ENV } = require('../config');
const { getDb, seedStarterFolders } = require('../db');
const { hashPassword, verifyPassword, generateToken, verifyTotp } = require('../crypto');
const { sendVerificationEmail, sendPasswordResetEmail } = require('../email');
const {
  signUserToken,
  setAuthCookie,
  clearAuthCookie,
  invalidateUserCache,
  requireAuth,
} = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');
const { ensureDemoFilesForUser } = require('../demoFiles');

const router = express.Router();
const resendCooldowns = new Map(); // email -> timestamp
const resetCooldowns = new Map(); // email -> timestamp

const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyPrefix: 'auth-login',
  message: 'Too many sign-in attempts. Please try again in 15 minutes.',
});
const registerLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 10,
  keyPrefix: 'auth-register',
  message: 'Too many registration attempts. Please try again later.',
});
const resetLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 8,
  keyPrefix: 'auth-reset',
  message: 'Too many password reset requests. Please try again later.',
});
const verifyMgmtLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyPrefix: 'auth-verify-mgmt',
  message: 'Too many verification requests. Please try again later.',
});

function hashResetToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

function getRequestOrigin(req) {
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.get('host');
  if (host) return `${proto}://${host}`;
  return undefined;
}

function validatePasswordStrength(pw) {
  if (!pw || pw.length < 8) return 'Password must be at least 8 characters';
  if (!/[A-Z]/.test(pw)) return 'Password must include an uppercase letter';
  if (!/[a-z]/.test(pw)) return 'Password must include a lowercase letter';
  if (!/[0-9]/.test(pw)) return 'Password must include a number';
  if (!/[^A-Za-z0-9]/.test(pw)) return 'Password must include a special symbol';
  return null;
}

function sanitizeUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    fullName: u.full_name,
    email: u.email,
    emailVerified: Boolean(u.email_verified),
    totpEnabled: Boolean(u.totp_enabled),
    tgUsername: u.tg_username || null,
    tgPhone: u.tg_phone || null,
    tgConnected: Boolean(u.tg_username || u.tg_connected_at),
    tgConnectedAt: u.tg_connected_at || null,
    tgStorageChatId: u.tg_storage_chat_id || 'me',
    tgStorageChatTitle: u.tg_storage_chat_title || 'Saved Messages',
    createdAt: u.created_at,
  };
}

router.post('/register', registerLimiter, async (req, res) => {
  try {
    const fullName = String(req.body.fullName || '').trim();
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');

    if (!fullName || fullName.length < 2) {
      return res.status(400).json({ error: 'Please enter your full name' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address' });
    }
    const pwErr = validatePasswordStrength(password);
    if (pwErr) {
      return res.status(400).json({ error: pwErr });
    }

    const db = getDb();
    const existingRes = await db.execute({ sql: 'SELECT * FROM users WHERE email = ?', args: [email] });
    const existing = existingRes.rows[0];

    if (existing && existing.email_verified) {
      return res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
    }

    const passwordHash = await hashPassword(password);
    const verifyToken = generateToken(24);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const now = new Date().toISOString();

    if (existing) {
      await db.execute({
        sql: 'UPDATE users SET full_name = ?, password_hash = ?, verify_token = ?, verify_expires_at = ? WHERE id = ?',
        args: [fullName, passwordHash, verifyToken, expiresAt, existing.id],
      });
    } else {
      await db.execute({
        sql: `INSERT INTO users (id, full_name, email, password_hash, email_verified, verify_token, verify_expires_at, created_at)
              VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
        args: [uuidv4(), fullName, email, passwordHash, verifyToken, expiresAt, now],
      });
    }

    resendCooldowns.set(email, Date.now());
    const emailResult = await sendVerificationEmail({
      toEmail: email,
      fullName,
      token: verifyToken,
      origin: getRequestOrigin(req),
    });

    res.json({
      pendingVerification: true,
      email,
      emailSent: emailResult.sent,
      emailError: emailResult.sent ? null : emailResult.reason,
      fallbackVerifyUrl: NODE_ENV !== 'production' && !emailResult.sent ? emailResult.verifyUrl : null,
    });
  } catch (err) {
    console.error('[Auth] Register error:', err);
    res.status(500).json({ error: 'Failed to create account' });
  }
});

router.get('/verify-email', async (req, res) => {
  try {
    const token = String(req.query.token || '').trim();
    if (!token) return res.status(400).json({ error: 'Verification token is missing' });

    const db = getDb();
    const userRes = await db.execute({
      sql: 'SELECT * FROM users WHERE verify_token = ?',
      args: [token],
    });
    const user = userRes.rows[0];

    if (!user) {
      return res.status(400).json({ error: 'Invalid or already used verification link' });
    }
    if (user.verify_expires_at && new Date(user.verify_expires_at) < new Date()) {
      return res.status(400).json({ error: 'Verification link has expired. Please request a new one.' });
    }

    await db.execute({
      sql: 'UPDATE users SET email_verified = 1, verify_token = NULL, verify_expires_at = NULL WHERE id = ?',
      args: [user.id],
    });
    await seedStarterFolders(user.id);

    const updatedRes = await db.execute({ sql: 'SELECT * FROM users WHERE id = ?', args: [user.id] });
    const updatedUser = updatedRes.rows[0];
    const jwtToken = signUserToken(updatedUser);
    setAuthCookie(res, jwtToken);

    res.json({ ok: true, user: sanitizeUser(updatedUser) });
  } catch (err) {
    console.error('[Auth] Verify email error:', err);
    res.status(500).json({ error: 'Verification failed' });
  }
});

router.post('/resend-verification', verifyMgmtLimiter, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const lastSent = resendCooldowns.get(email) || 0;
    const elapsedSec = Math.floor((Date.now() - lastSent) / 1000);
    if (elapsedSec < 55) {
      return res.status(429).json({
        error: `Please wait ${55 - elapsedSec}s before resending`,
        retryAfter: 55 - elapsedSec,
      });
    }

    const db = getDb();
    const userRes = await db.execute({ sql: 'SELECT * FROM users WHERE email = ?', args: [email] });
    const user = userRes.rows[0];
    if (!user) return res.status(404).json({ error: 'Account not found' });
    if (user.email_verified) return res.status(400).json({ error: 'Email is already verified' });

    const verifyToken = generateToken(24);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    await db.execute({
      sql: 'UPDATE users SET verify_token = ?, verify_expires_at = ? WHERE id = ?',
      args: [verifyToken, expiresAt, user.id],
    });

    resendCooldowns.set(email, Date.now());
    const emailResult = await sendVerificationEmail({
      toEmail: email,
      fullName: user.full_name,
      token: verifyToken,
      origin: getRequestOrigin(req),
    });

    res.json({
      ok: true,
      emailSent: emailResult.sent,
      fallbackVerifyUrl: NODE_ENV !== 'production' && !emailResult.sent ? emailResult.verifyUrl : null,
    });
  } catch (err) {
    console.error('[Auth] Resend error:', err);
    res.status(500).json({ error: 'Failed to resend verification email' });
  }
});

router.post('/change-pending-email', verifyMgmtLimiter, async (req, res) => {
  try {
    const oldEmail = String(req.body.oldEmail || '').trim().toLowerCase();
    const newEmail = String(req.body.newEmail || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
      return res.status(400).json({ error: 'Please enter a valid new email address' });
    }
    if (!password) {
      return res.status(401).json({ error: 'Current account password is required to change email' });
    }

    const db = getDb();
    const conflict = await db.execute({ sql: 'SELECT id FROM users WHERE email = ?', args: [newEmail] });
    if (conflict.rows[0]) {
      return res.status(409).json({ error: 'That email address is already registered' });
    }

    const userRes = await db.execute({
      sql: 'SELECT * FROM users WHERE email = ? AND email_verified = 0',
      args: [oldEmail],
    });
    const user = userRes.rows[0];
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid credentials or pending account not found' });
    }

    const verifyToken = generateToken(24);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    await db.execute({
      sql: 'UPDATE users SET email = ?, verify_token = ?, verify_expires_at = ? WHERE id = ?',
      args: [newEmail, verifyToken, expiresAt, user.id],
    });

    resendCooldowns.set(newEmail, Date.now());
    const emailResult = await sendVerificationEmail({
      toEmail: newEmail,
      fullName: user.full_name,
      token: verifyToken,
      origin: getRequestOrigin(req),
    });

    res.json({
      ok: true,
      email: newEmail,
      emailSent: emailResult.sent,
      fallbackVerifyUrl: NODE_ENV !== 'production' && !emailResult.sent ? emailResult.verifyUrl : null,
    });
  } catch (err) {
    console.error('[Auth] Change pending email error:', err);
    res.status(500).json({ error: 'Failed to update email' });
  }
});

router.post('/login', loginLimiter, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const totpCode = String(req.body.totpCode || '').trim();

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const db = getDb();
    const userRes = await db.execute({ sql: 'SELECT * FROM users WHERE email = ?', args: [email] });
    const user = userRes.rows[0];

    if (!user || !(await verifyPassword(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (!user.email_verified) {
      return res.status(403).json({
        error: 'Please verify your email address before signing in',
        needsVerification: true,
        email: user.email,
      });
    }

    if (user.totp_enabled && user.totp_secret) {
      if (!totpCode) {
        return res.json({ requires2FA: true });
      }
      if (!verifyTotp(totpCode, user.totp_secret)) {
        return res.status(401).json({ error: 'Invalid 2FA authenticator code' });
      }
    }

    await seedStarterFolders(user.id);
    const jwtToken = signUserToken(user);
    setAuthCookie(res, jwtToken);

    res.json({ ok: true, user: sanitizeUser(user) });
  } catch (err) {
    console.error('[Auth] Login error:', err);
    res.status(500).json({ error: 'Sign in failed' });
  }
});

router.post('/demo', async (req, res) => {
  try {
    const db = getDb();
    const demoEmail = 'demo@teledrive.cloud';
    let userRes = await db.execute({ sql: 'SELECT * FROM users WHERE email = ?', args: [demoEmail] });
    let user = userRes.rows[0];

    if (!user) {
      const userId = uuidv4();
      const pwHash = await hashPassword('DemoPass@2026!');
      const now = new Date().toISOString();
      await db.execute({
        sql: `INSERT INTO users (id, full_name, email, password_hash, email_verified, created_at)
              VALUES (?, 'Demo Explorer', ?, ?, 1, ?)`,
        args: [userId, demoEmail, pwHash, now],
      });
      await seedStarterFolders(userId);
      userRes = await db.execute({ sql: 'SELECT * FROM users WHERE id = ?', args: [userId] });
      user = userRes.rows[0];
    }

    await ensureDemoFilesForUser(db, user.id);

    const jwtToken = signUserToken(user);
    setAuthCookie(res, jwtToken);
    res.json({ ok: true, user: sanitizeUser(user) });
  } catch (err) {
    console.error('[Auth] Demo login error:', err);
    res.status(500).json({ error: 'Failed to launch interactive demo' });
  }
});

router.post('/forgot-password', resetLimiter, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address' });
    }
    if (email === 'demo@teledrive.cloud') {
      return res.status(400).json({ error: 'Demo account password cannot be reset' });
    }

    const lastSent = resetCooldowns.get(email) || 0;
    const elapsedSec = Math.floor((Date.now() - lastSent) / 1000);
    if (elapsedSec < 60) {
      return res.status(429).json({
        error: `Please wait ${60 - elapsedSec}s before requesting another reset link`,
        retryAfter: 60 - elapsedSec,
      });
    }
    resetCooldowns.set(email, Date.now());

    const db = getDb();
    const userRes = await db.execute({
      sql: 'SELECT id, full_name, email, email_verified FROM users WHERE email = ?',
      args: [email],
    });
    const user = userRes.rows[0];

    if (user && user.email_verified) {
      const rawToken = generateToken(24);
      const tokenHash = hashResetToken(rawToken);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

      await db.execute({
        sql: 'UPDATE users SET reset_token_hash = ?, reset_expires_at = ? WHERE id = ?',
        args: [tokenHash, expiresAt, user.id],
      });

      await sendPasswordResetEmail({
        toEmail: user.email,
        fullName: user.full_name,
        token: rawToken,
        origin: getRequestOrigin(req),
      });
    }

    res.json({
      ok: true,
      message: 'If an account exists for that email, a password reset link has been sent.',
    });
  } catch (err) {
    console.error('[Auth] Forgot password error:', err);
    res.status(500).json({ error: 'Failed to process password reset request' });
  }
});

router.post('/reset-password', resetLimiter, async (req, res) => {
  try {
    const token = String(req.body.token || '').trim();
    const newPassword = String(req.body.newPassword || '');
    if (!token) {
      return res.status(400).json({ error: 'Reset token is missing' });
    }
    const pwErr = validatePasswordStrength(newPassword);
    if (pwErr) {
      return res.status(400).json({ error: pwErr });
    }

    const db = getDb();
    const tokenHash = hashResetToken(token);
    const userRes = await db.execute({
      sql: 'SELECT id, reset_expires_at FROM users WHERE reset_token_hash = ?',
      args: [tokenHash],
    });
    const user = userRes.rows[0];

    if (!user || !user.reset_expires_at || new Date(user.reset_expires_at) < new Date()) {
      return res.status(400).json({ error: 'Reset link is invalid or has expired' });
    }

    const newHash = await hashPassword(newPassword);
    await db.execute({
      sql: 'UPDATE users SET password_hash = ?, reset_token_hash = NULL, reset_expires_at = NULL WHERE id = ?',
      args: [newHash, user.id],
    });
    invalidateUserCache(user.id);

    res.json({ ok: true, message: 'Password updated successfully! You can now sign in.' });
  } catch (err) {
    console.error('[Auth] Reset password error:', err);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

router.post('/logout', (req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: sanitizeUser(req.user) });
});

module.exports = router;
module.exports.sanitizeUser = sanitizeUser;

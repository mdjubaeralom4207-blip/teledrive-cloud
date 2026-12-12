const express = require('express');
const { getDb } = require('../db');
const { requireAuth, invalidateUserCache } = require('../middleware/auth');
const { TELEGRAM_API_ID, TELEGRAM_API_HASH } = require('../config');
const {
  hashPassword,
  verifyPassword,
  generateTotpSecret,
  verifyTotp,
  getOtpAuthUri,
  encryptString,
  decryptString,
} = require('../crypto');
const {
  startPhoneAuth,
  verifyPhoneCode,
  verifyTwoFactorPassword,
  disconnectUser,
  listUserChannels,
  setUserStorageTarget,
} = require('../telegram/manager');
const { sanitizeUser } = require('./auth');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();
router.use(requireAuth);

const accountSecLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyPrefix: 'account-sec',
  message: 'Too many security attempts. Please try again later.',
});
const telegramAuthLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyPrefix: 'tg-auth',
  message: 'Too many Telegram verification attempts. Please try again later.',
});

function isDemoAccount(user) {
  return String(user?.email || '').toLowerCase() === 'demo@teledrive.cloud';
}

function rejectIfDemo(req, res, next) {
  if (isDemoAccount(req.user)) {
    return res.status(403).json({
      error: 'Demo account settings cannot be modified. Create a free account for full access!',
    });
  }
  next();
}

router.patch('/profile', rejectIfDemo, async (req, res) => {
  try {
    const fullName = String(req.body.fullName || '').trim();
    const requestedEmail =
      req.body.email !== undefined ? String(req.body.email || '').trim().toLowerCase() : null;
    if (!fullName) return res.status(400).json({ error: 'Full name cannot be empty' });
    if (requestedEmail !== null && requestedEmail !== req.user.email.toLowerCase()) {
      return res.status(400).json({
        error: 'Account email cannot be changed directly for security reasons',
      });
    }

    const db = getDb();
    await db.execute({
      sql: 'UPDATE users SET full_name = ? WHERE id = ?',
      args: [fullName, req.user.id],
    });
    invalidateUserCache(req.user.id);

    const updated = await db.execute({ sql: 'SELECT * FROM users WHERE id = ?', args: [req.user.id] });
    res.json({ ok: true, user: sanitizeUser(updated.rows[0]) });
  } catch (err) {
    console.error('[Account] Profile update error:', err);
    res.status(500).json({ error: 'Failed to save profile' });
  }
});

router.post('/password', rejectIfDemo, accountSecLimiter, async (req, res) => {
  try {
    const currentPassword = String(req.body.currentPassword || '');
    const newPassword = String(req.body.newPassword || '');
    if (newPassword.length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters' });
    }

    const db = getDb();
    const userRes = await db.execute({ sql: 'SELECT password_hash FROM users WHERE id = ?', args: [req.user.id] });
    const row = userRes.rows[0];
    if (!row || !(await verifyPassword(currentPassword, row.password_hash))) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    const newHash = await hashPassword(newPassword);
    await db.execute({ sql: 'UPDATE users SET password_hash = ? WHERE id = ?', args: [newHash, req.user.id] });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to change password' });
  }
});

router.post('/2fa/setup', rejectIfDemo, async (req, res) => {
  try {
    const secret = generateTotpSecret();
    const db = getDb();
    await db.execute({
      sql: 'UPDATE users SET totp_secret = ? WHERE id = ?',
      args: [secret, req.user.id],
    });
    const otpAuthUri = getOtpAuthUri(req.user.email, secret);
    res.json({ secret, otpAuthUri });
  } catch {
    res.status(500).json({ error: 'Failed to generate 2FA secret' });
  }
});

router.post('/2fa/enable', rejectIfDemo, accountSecLimiter, async (req, res) => {
  try {
    const code = String(req.body.code || '').trim();
    const db = getDb();
    const userRes = await db.execute({ sql: 'SELECT totp_secret FROM users WHERE id = ?', args: [req.user.id] });
    const secret = userRes.rows[0]?.totp_secret;
    if (!secret || !verifyTotp(code, secret)) {
      return res.status(400).json({ error: 'Invalid 6-digit authenticator code' });
    }
    await db.execute({ sql: 'UPDATE users SET totp_enabled = 1 WHERE id = ?', args: [req.user.id] });
    invalidateUserCache(req.user.id);
    res.json({ ok: true, totpEnabled: true });
  } catch {
    res.status(500).json({ error: 'Failed to enable 2FA' });
  }
});

router.post('/2fa/disable', rejectIfDemo, accountSecLimiter, async (req, res) => {
  try {
    const currentPassword = String(req.body?.currentPassword || '');
    if (!currentPassword) {
      return res.status(401).json({ error: 'Current password is required to disable 2FA' });
    }
    const db = getDb();
    const userRes = await db.execute({
      sql: 'SELECT password_hash FROM users WHERE id = ?',
      args: [req.user.id],
    });
    const row = userRes.rows[0];
    if (!row || !(await verifyPassword(currentPassword, row.password_hash))) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    await db.execute({
      sql: 'UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?',
      args: [req.user.id],
    });
    invalidateUserCache(req.user.id);
    res.json({ ok: true, totpEnabled: false });
  } catch {
    res.status(500).json({ error: 'Failed to disable 2FA' });
  }
});

// Telegram MTProto Integration
router.get('/telegram/client-config', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const demo = isDemoAccount(req.user);
    if (demo) {
      return res.json({
        apiId: TELEGRAM_API_ID,
        apiHash: TELEGRAM_API_HASH,
        sessionString: null,
        connected: false,
        username: null,
        phone: null,
        connectedAt: null,
        storageChatId: 'me',
        storageChatTitle: 'Saved Messages',
        isDemo: true,
      });
    }

    const db = getDb();
    const rowRes = await db.execute({
      sql: 'SELECT tg_session_enc, tg_username, tg_phone, tg_connected_at, tg_storage_chat_id, tg_storage_chat_title FROM users WHERE id = ?',
      args: [req.user.id],
    });
    const row = rowRes.rows[0] || {};
    let sessionString = null;
    if (row.tg_session_enc) {
      try {
        sessionString = decryptString(row.tg_session_enc) || null;
      } catch {
        sessionString = null;
      }
    }

    res.json({
      apiId: TELEGRAM_API_ID,
      apiHash: TELEGRAM_API_HASH,
      sessionString,
      connected: Boolean(sessionString),
      username: row.tg_username || null,
      phone: row.tg_phone || null,
      connectedAt: row.tg_connected_at || null,
      storageChatId: row.tg_storage_chat_id || 'me',
      storageChatTitle: row.tg_storage_chat_title || 'Saved Messages',
      isDemo: false,
    });
  } catch (err) {
    console.error('[Account] Telegram client-config error:', err);
    res.status(500).json({ error: 'Failed to load Telegram client configuration' });
  }
});

router.post('/telegram/save-session', rejectIfDemo, async (req, res) => {
  try {
    const sessionString = String(req.body?.sessionString || '').trim();
    if (!sessionString) {
      return res.status(400).json({ error: 'Telegram session string is required' });
    }
    const username = req.body?.username ? String(req.body.username).trim() : 'Telegram User';
    const phone = req.body?.phone ? String(req.body.phone).trim() : '';
    const now = new Date().toISOString();
    const encrypted = encryptString(sessionString);

    const db = getDb();
    await db.execute({
      sql: 'UPDATE users SET tg_session_enc = ?, tg_username = ?, tg_phone = ?, tg_connected_at = ? WHERE id = ?',
      args: [encrypted, username, phone, now, req.user.id],
    });

    const existingSys = await db.execute({
      sql: "SELECT value FROM system_settings WHERE key = 'default_tg_session'",
      args: [],
    });
    if (!existingSys.rows[0]?.value) {
      await db.execute({
        sql: "INSERT OR REPLACE INTO system_settings (key, value) VALUES ('default_tg_session', ?)",
        args: [encrypted],
      });
    }

    invalidateUserCache(req.user.id);
    res.json({
      ok: true,
      connected: true,
      username,
      phone,
      connectedAt: now,
    });
  } catch (err) {
    console.error('[Account] Save Telegram session error:', err);
    res.status(500).json({ error: 'Failed to save Telegram session' });
  }
});

router.get('/telegram/status', async (req, res) => {
  res.json({
    connected: Boolean(req.user.tg_username || req.user.tg_connected_at),
    username: req.user.tg_username || null,
    phone: req.user.tg_phone || null,
    connectedAt: req.user.tg_connected_at || null,
    storageChatId: req.user.tg_storage_chat_id || 'me',
    storageChatTitle: req.user.tg_storage_chat_title || 'Saved Messages',
  });
});

router.get('/telegram/channels', async (req, res) => {
  try {
    const channels = await listUserChannels(req.user.id);
    res.json({
      channels,
      currentChatId: req.user.tg_storage_chat_id || 'me',
      currentChatTitle: req.user.tg_storage_chat_title || 'Saved Messages',
    });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to load Telegram channels' });
  }
});

router.post('/telegram/storage-target', rejectIfDemo, async (req, res) => {
  try {
    if (req.body?.direct === true) {
      const rawChatId = String(req.body.chatId || 'me').trim() || 'me';
      const rawTitle = String(req.body.chatTitle || (rawChatId === 'me' ? 'Saved Messages' : rawChatId)).trim();
      const db = getDb();
      await db.execute({
        sql: 'UPDATE users SET tg_storage_chat_id = ?, tg_storage_chat_title = ? WHERE id = ?',
        args: [rawChatId, rawTitle, req.user.id],
      });
      invalidateUserCache(req.user.id);
      return res.json({
        ok: true,
        storageChatId: rawChatId,
        storageChatTitle: rawTitle,
      });
    }
    const result = await setUserStorageTarget(req.user.id, {
      chatId: req.body.chatId,
      chatTitle: req.body.chatTitle,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to save storage destination' });
  }
});

router.post('/telegram/send-code', rejectIfDemo, telegramAuthLimiter, async (req, res) => {
  try {
    const result = await startPhoneAuth(req.user.id, req.body.phoneNumber);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to send Telegram verification code' });
  }
});

router.post('/telegram/verify-code', rejectIfDemo, telegramAuthLimiter, async (req, res) => {
  try {
    const result = await verifyPhoneCode(req.user.id, req.body.code);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Verification failed' });
  }
});

router.post('/telegram/verify-2fa', rejectIfDemo, telegramAuthLimiter, async (req, res) => {
  try {
    const result = await verifyTwoFactorPassword(req.user.id, req.body.password);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message || '2FA verification failed' });
  }
});

router.post('/telegram/disconnect', rejectIfDemo, async (req, res) => {
  try {
    await disconnectUser(req.user.id);
    res.json({ ok: true, connected: false });
  } catch {
    res.status(500).json({ error: 'Failed to disconnect Telegram' });
  }
});

// Storage & Analytics
router.get('/analytics', async (req, res) => {
  try {
    const db = getDb();
    const filesRes = await db.execute({
      sql: 'SELECT mime_type, size, is_imported, storage_type FROM files WHERE user_id = ? AND is_trashed = 0',
      args: [req.user.id],
    });
    const foldersRes = await db.execute({
      sql: 'SELECT COUNT(*) AS cnt FROM folders WHERE user_id = ? AND is_trashed = 0',
      args: [req.user.id],
    });

    let totalBytes = 0;
    let importedCount = 0;
    const breakdown = {
      videos: { count: 0, bytes: 0 },
      photos: { count: 0, bytes: 0 },
      pdfs: { count: 0, bytes: 0 },
      audio: { count: 0, bytes: 0 },
      other: { count: 0, bytes: 0 },
    };

    for (const f of filesRes.rows) {
      const sz = Number(f.size || 0);
      totalBytes += sz;
      if (f.is_imported) importedCount += 1;

      const m = String(f.mime_type || '');
      if (m.startsWith('video/')) {
        breakdown.videos.count += 1;
        breakdown.videos.bytes += sz;
      } else if (m.startsWith('image/')) {
        breakdown.photos.count += 1;
        breakdown.photos.bytes += sz;
      } else if (m.includes('pdf') || m.startsWith('text/') || m.includes('document')) {
        breakdown.pdfs.count += 1;
        breakdown.pdfs.bytes += sz;
      } else if (m.startsWith('audio/')) {
        breakdown.audio.count += 1;
        breakdown.audio.bytes += sz;
      } else {
        breakdown.other.count += 1;
        breakdown.other.bytes += sz;
      }
    }

    res.json({
      totalBytes,
      totalFiles: filesRes.rows.length,
      totalFolders: Number(foldersRes.rows[0]?.cnt || 0),
      importedCount,
      breakdown,
    });
  } catch (err) {
    console.error('[Account] Analytics error:', err);
    res.status(500).json({ error: 'Failed to load storage analytics' });
  }
});

module.exports = router;

const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { TELEGRAM_API_ID, TELEGRAM_API_HASH } = require('../config');
const { encryptString, decryptString } = require('../crypto');
const { getDb } = require('../db');

const activeClients = new Map(); // userId -> TelegramClient
const pendingAuth = new Map();   // userId -> { client, phoneNumber, phoneCodeHash, createdAt }

// Clean up expired pending auth sessions older than 10 mins
setInterval(() => {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [uid, entry] of pendingAuth.entries()) {
    if (entry.createdAt < cutoff) {
      entry.client.disconnect().catch(() => {});
      pendingAuth.delete(uid);
    }
  }
}, 60 * 1000).unref();

function assertTelegramConfigured() {
  if (!TELEGRAM_API_ID || !TELEGRAM_API_HASH) {
    throw new Error('TELEGRAM_API_ID and TELEGRAM_API_HASH are not configured in .env');
  }
}

async function createClient(sessionStr = '') {
  assertTelegramConfigured();
  const client = new TelegramClient(
    new StringSession(sessionStr),
    TELEGRAM_API_ID,
    TELEGRAM_API_HASH,
    { connectionRetries: 5 }
  );
  if (typeof client.setLogLevel === 'function') {
    client.setLogLevel('none');
  }
  await client.connect();
  return client;
}

async function persistConnectedSession(userId, client, phoneNumber) {
  const me = await client.getMe();
  const sessionStr = client.session.save();
  const encrypted = encryptString(sessionStr);
  const username = me?.username ? `@${me.username}` : me?.firstName || 'Telegram User';
  const now = new Date().toISOString();

  const db = getDb();
  await db.execute({
    sql: 'UPDATE users SET tg_session_enc = ?, tg_username = ?, tg_phone = ?, tg_connected_at = ? WHERE id = ?',
    args: [encrypted, username, phoneNumber || me?.phone || '', now, userId],
  });

  // Also cache in system_settings as a shared node fallback if none exists yet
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

  const prev = activeClients.get(userId);
  if (prev && prev !== client) {
    prev.disconnect().catch(() => {});
  }
  activeClients.set(userId, client);

  return { username, phone: phoneNumber || me?.phone || '', connectedAt: now };
}

async function startPhoneAuth(userId, phoneNumber) {
  const cleanPhone = String(phoneNumber || '').trim();
  if (!cleanPhone.startsWith('+') || cleanPhone.length < 7) {
    throw new Error('Please enter a valid phone number with country code (e.g. +8801XXXXXXXXX)');
  }

  const existingPending = pendingAuth.get(userId);
  if (existingPending) {
    await existingPending.client.disconnect().catch(() => {});
    pendingAuth.delete(userId);
  }

  const client = await createClient('');
  const result = await client.sendCode(
    { apiId: TELEGRAM_API_ID, apiHash: TELEGRAM_API_HASH },
    cleanPhone
  );

  pendingAuth.set(userId, {
    client,
    phoneNumber: cleanPhone,
    phoneCodeHash: result.phoneCodeHash,
    createdAt: Date.now(),
  });

  return { ok: true, phoneNumber: cleanPhone };
}

async function verifyPhoneCode(userId, code) {
  const pending = pendingAuth.get(userId);
  if (!pending) {
    throw new Error('No pending verification session. Please send the code again.');
  }
  const cleanCode = String(code || '').trim();
  if (!cleanCode) {
    throw new Error('Verification code is required');
  }

  try {
    await pending.client.invoke(
      new Api.auth.SignIn({
        phoneNumber: pending.phoneNumber,
        phoneCodeHash: pending.phoneCodeHash,
        phoneCode: cleanCode,
      })
    );
    const info = await persistConnectedSession(userId, pending.client, pending.phoneNumber);
    pendingAuth.delete(userId);
    return { connected: true, requires2FA: false, ...info };
  } catch (err) {
    const msg = err?.errorMessage || err?.message || '';
    if (msg.includes('SESSION_PASSWORD_NEEDED')) {
      return { connected: false, requires2FA: true };
    }
    throw new Error(msg || 'Invalid verification code');
  }
}

async function verifyTwoFactorPassword(userId, password) {
  const pending = pendingAuth.get(userId);
  if (!pending) {
    throw new Error('No pending 2FA session. Please start authentication again.');
  }
  if (!password) {
    throw new Error('2-Step Verification password is required');
  }

  try {
    await pending.client.signInWithPassword(
      { apiId: TELEGRAM_API_ID, apiHash: TELEGRAM_API_HASH },
      {
        password: async () => password,
        onError: (err) => {
          throw err;
        },
      }
    );
    const info = await persistConnectedSession(userId, pending.client, pending.phoneNumber);
    pendingAuth.delete(userId);
    return { connected: true, ...info };
  } catch (err) {
    throw new Error(err?.errorMessage || err?.message || 'Invalid 2-Step Verification password');
  }
}

async function getClientForUser(userId) {
  if (!TELEGRAM_API_ID || !TELEGRAM_API_HASH) return null;

  const cached = activeClients.get(userId);
  if (cached) {
    if (!cached.connected) {
      await cached.connect().catch(() => {});
    }
    if (cached.connected) return cached;
  }

  const db = getDb();
  const res = await db.execute({
    sql: 'SELECT tg_session_enc FROM users WHERE id = ?',
    args: [userId],
  });
  const encSession = res.rows[0]?.tg_session_enc;
  if (!encSession) return null;

  try {
    const sessionStr = decryptString(encSession);
    if (!sessionStr) return null;
    const client = await createClient(sessionStr);
    activeClients.set(userId, client);
    return client;
  } catch (err) {
    console.error('[Telegram] Failed to restore session for user', userId, err.message);
    return null;
  }
}

async function disconnectUser(userId) {
  const cached = activeClients.get(userId);
  if (cached) {
    await cached.disconnect().catch(() => {});
    activeClients.delete(userId);
  }
  const pending = pendingAuth.get(userId);
  if (pending) {
    await pending.client.disconnect().catch(() => {});
    pendingAuth.delete(userId);
  }
  const db = getDb();
  await db.execute({
    sql: 'UPDATE users SET tg_session_enc = NULL, tg_username = NULL, tg_phone = NULL, tg_connected_at = NULL WHERE id = ?',
    args: [userId],
  });
}

module.exports = {
  startPhoneAuth,
  verifyPhoneCode,
  verifyTwoFactorPassword,
  getClientForUser,
  disconnectUser,
};

const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const bigInt = require('big-integer');
const { TELEGRAM_API_ID, TELEGRAM_API_HASH } = require('../config');
const { encryptString, decryptString } = require('../crypto');
const { getDb } = require('../db');
const { invalidateUserCache } = require('../middleware/auth');

const activeClients = new Map(); // userId -> TelegramClient
const connectingClients = new Map(); // userId -> Promise<TelegramClient|null>
const resettingClients = new Map(); // userId -> Promise<TelegramClient|null>
const pendingAuth = new Map();   // userId -> { client, phoneNumber, phoneCodeHash, createdAt }

function withTimeout(promise, ms, message = 'Operation timed out') {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(message);
      err.code = 'MTPROTO_TIMEOUT';
      reject(err);
    }, ms);
  });
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    timeoutPromise,
  ]).catch((err) => {
    // Prevent unhandled rejection if the underlying promise rejects after timeout
    promise.catch(() => {});
    throw err;
  });
}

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
    { connectionRetries: 5, floodSleepThreshold: 15 }
  );
  if (typeof client.setLogLevel === 'function') {
    client.setLogLevel('none');
  }
  try {
    await withTimeout(client.connect(), 25000, 'Telegram connection timed out');
  } catch (err) {
    client.disconnect().catch(() => {});
    throw err;
  }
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
  invalidateUserCache(userId);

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
      await withTimeout(cached.connect(), 15000, 'Telegram reconnect timed out').catch(() => {});
    }
    if (cached.connected) return cached;
    activeClients.delete(userId);
    cached.disconnect().catch(() => {});
  }

  if (connectingClients.has(userId)) {
    return connectingClients.get(userId);
  }

  const connectPromise = (async () => {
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
  })().finally(() => {
    connectingClients.delete(userId);
  });

  connectingClients.set(userId, connectPromise);
  return connectPromise;
}

async function resetClientForUser(userId) {
  if (!TELEGRAM_API_ID || !TELEGRAM_API_HASH) return null;
  if (resettingClients.has(userId)) {
    return resettingClients.get(userId);
  }

  const resetPromise = (async () => {
    const old = activeClients.get(userId);
    if (old) {
      activeClients.delete(userId);
      await old.disconnect().catch(() => {});
    }
    return getClientForUser(userId);
  })().finally(() => {
    resettingClients.delete(userId);
  });

  resettingClients.set(userId, resetPromise);
  return resetPromise;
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
    sql: "UPDATE users SET tg_session_enc = NULL, tg_username = NULL, tg_phone = NULL, tg_connected_at = NULL, tg_storage_chat_id = 'me', tg_storage_chat_title = 'Saved Messages' WHERE id = ?",
    args: [userId],
  });
  invalidateUserCache(userId);
}

function normalizeId(val) {
  return String(val ?? '').trim().replace(/^-100/, '').replace(/^-/, '');
}

async function resolveEntityWithFallback(client, chatId, channelUsername = null) {
  if ((!chatId || chatId === 'me') && !channelUsername) {
    return 'me';
  }

  if (channelUsername) {
    try {
      return await client.getEntity(channelUsername);
    } catch {
      // continue to chatId resolution
    }
  }

  const raw = String(chatId || '').trim();
  if (!raw || raw === 'me') return 'me';

  // Try direct entity lookup (works for @usernames and cached IDs)
  try {
    return await client.getEntity(raw);
  } catch {
    // ignore
  }

  // Try numeric PeerChannel / numeric ID if raw is numeric
  const stripped = normalizeId(raw);
  if (/^\d+$/.test(stripped)) {
    try {
      return await client.getEntity(bigInt(raw));
    } catch {
      // ignore
    }
    try {
      return await client.getEntity(new Api.PeerChannel({ channelId: bigInt(stripped) }));
    } catch {
      // ignore
    }
  }

  // Populate GramJS entity cache via getDialogs (essential after server restarts)
  const dialogs = await client.getDialogs({ limit: 400 });
  const targetClean = stripped.toLowerCase();
  for (const d of dialogs) {
    const ent = d.entity;
    const dIdClean = normalizeId(d.id?.toString?.() ?? d.id);
    const entIdClean = normalizeId(ent?.id?.toString?.() ?? ent?.id);
    const entUser = ent?.username ? `@${ent.username}`.toLowerCase() : '';
    const rawLower = raw.toLowerCase();

    if (
      (targetClean && (dIdClean === targetClean || entIdClean === targetClean)) ||
      (entUser && (entUser === rawLower || ent?.username?.toLowerCase() === rawLower))
    ) {
      return d.inputEntity || ent;
    }
  }

  throw new Error(`Could not resolve Telegram chat/channel (${raw}). Make sure your connected account is a member/admin of that channel.`);
}

async function listUserChannels(userId) {
  const client = await getClientForUser(userId);
  if (!client) {
    throw new Error('Telegram account is not connected');
  }

  const dialogs = await client.getDialogs({ limit: 150 });
  const channels = [];

  for (const d of dialogs) {
    const ent = d.entity;
    if (!ent) continue;
    const isChannel = ent.className === 'Channel';
    const isGroupChat = ent.className === 'Chat';
    if (!isChannel && !isGroupChat) continue;

    // Only list channels/groups where the user can post files
    const canPost = isChannel
      ? Boolean(ent.creator || ent.adminRights?.postMessages || ent.megagroup)
      : true;
    if (!canPost) continue;

    const rawId = ent.id?.toString?.() ?? String(d.id);
    const canonicalId = isChannel && !rawId.startsWith('-100') ? `-100${normalizeId(rawId)}` : String(d.id);

    channels.push({
      id: canonicalId,
      title: d.title || ent.title || 'Unnamed Channel',
      username: ent.username ? `@${ent.username}` : null,
      isBroadcast: Boolean(ent.broadcast),
    });
  }

  return channels;
}

async function setUserStorageTarget(userId, { chatId, chatTitle }) {
  const raw = String(chatId || 'me').trim();
  const db = getDb();

  if (!raw || raw === 'me') {
    await db.execute({
      sql: "UPDATE users SET tg_storage_chat_id = 'me', tg_storage_chat_title = 'Saved Messages' WHERE id = ?",
      args: [userId],
    });
    invalidateUserCache(userId);
    return { storageChatId: 'me', storageChatTitle: 'Saved Messages' };
  }

  const client = await getClientForUser(userId);
  if (!client) {
    throw new Error('Connect your Telegram account first before selecting a channel');
  }

  const resolved = await resolveEntityWithFallback(client, raw);
  let canonicalId = raw;
  let resolvedTitle = chatTitle || raw;

  if (resolved && typeof resolved !== 'string') {
    // Try fetching full entity info if we only got an InputPeerChannel
    let ent = resolved;
    if (!ent.title && !ent.className?.includes('Channel')) {
      try {
        ent = await client.getEntity(resolved);
      } catch {
        // keep resolved
      }
    }
    const numeric = normalizeId(ent.channelId?.toString?.() ?? ent.id?.toString?.() ?? raw);
    if (numeric && /^\d+$/.test(numeric)) {
      canonicalId = `-100${numeric}`;
    }
    if (ent.title) {
      resolvedTitle = ent.title;
    }
  }

  await db.execute({
    sql: 'UPDATE users SET tg_storage_chat_id = ?, tg_storage_chat_title = ? WHERE id = ?',
    args: [canonicalId, resolvedTitle, userId],
  });
  invalidateUserCache(userId);

  return { storageChatId: canonicalId, storageChatTitle: resolvedTitle };
}

module.exports = {
  startPhoneAuth,
  verifyPhoneCode,
  verifyTwoFactorPassword,
  getClientForUser,
  resetClientForUser,
  disconnectUser,
  resolveEntityWithFallback,
  listUserChannels,
  setUserStorageTarget,
};

import { apiFetch } from '../api/client';

const WEB_DC_HOSTS = {
  1: 'pluto.web.telegram.org',
  2: 'venus.web.telegram.org',
  3: 'aurora.web.telegram.org',
  4: 'vesta.web.telegram.org',
  5: 'flora.web.telegram.org',
};

let gramJsPromise = null;
async function loadGramJs() {
  if (!gramJsPromise) {
    gramJsPromise = (async () => {
      const [bufferMod, telegramMod, sessionsMod, helpersMod, errorsMod, bigIntMod] = await Promise.all([
        import('buffer'),
        import('telegram'),
        import('telegram/sessions'),
        import('telegram/Helpers'),
        import('telegram/errors'),
        import('big-integer'),
      ]);
      const BufferCtor = bufferMod.Buffer || window.Buffer;
      if (typeof window !== 'undefined' && BufferCtor && !window.Buffer) {
        window.Buffer = BufferCtor;
      }
      if (typeof globalThis !== 'undefined' && BufferCtor && !globalThis.Buffer) {
        globalThis.Buffer = BufferCtor;
      }
      return {
        TelegramClient: telegramMod.TelegramClient,
        Api: telegramMod.Api,
        StringSession: sessionsMod.StringSession,
        readBigIntFromBuffer: helpersMod.readBigIntFromBuffer,
        generateRandomBytes: helpersMod.generateRandomBytes,
        sleep: helpersMod.sleep,
        FloodWaitError: errorsMod.FloodWaitError,
        FileMigrateError: errorsMod.FileMigrateError,
        bigInt: bigIntMod.default || bigIntMod,
        Buffer: BufferCtor,
      };
    })().catch((err) => {
      gramJsPromise = null;
      throw err;
    });
  }
  return gramJsPromise;
}

let cachedConfig = null;
let configPromise = null;
let activeClient = null;
let activeSessionStr = null;
let connectingPromise = null;
let resettingPromise = null;
let pendingAuth = null; // { client, phoneNumber, phoneCodeHash, createdAt }

export function invalidateClientConfig() {
  cachedConfig = null;
  configPromise = null;
}

export async function fetchClientConfig(force = false) {
  if (!force && cachedConfig) return cachedConfig;
  if (!force && configPromise) return configPromise;
  configPromise = apiFetch('/account/telegram/client-config')
    .then((cfg) => {
      cachedConfig = cfg;
      return cfg;
    })
    .finally(() => {
      configPromise = null;
    });
  return configPromise;
}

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
    promise.catch(() => {});
    throw err;
  });
}

function normalizeSessionForBrowser(StringSession, sessionStr = '') {
  const session = new StringSession(sessionStr || '');
  if (sessionStr && session.dcId) {
    const dcId = Number(session.dcId);
    const addr = String(session.serverAddress || '');
    if (dcId >= 1 && dcId <= 5 && (!addr || !addr.endsWith('.web.telegram.org'))) {
      session.setDC(dcId, WEB_DC_HOSTS[dcId] || 'vesta.web.telegram.org', 443);
    }
  }
  return session;
}

async function createBrowserClient(sessionStr = '') {
  const cfg = await fetchClientConfig();
  if (!cfg.apiId || !cfg.apiHash) {
    throw new Error('Telegram API credentials are not configured on the server.');
  }
  const { TelegramClient, StringSession } = await loadGramJs();
  const session = normalizeSessionForBrowser(StringSession, sessionStr);
  const client = new TelegramClient(session, Number(cfg.apiId), cfg.apiHash, {
    connectionRetries: 5,
    floodSleepThreshold: 15,
    useWSS: true,
    autoReconnect: true,
  });
  if (typeof client.setLogLevel === 'function') {
    client.setLogLevel('none');
  }
  try {
    await withTimeout(client.connect(), 25000, 'Telegram WebSocket connection timed out');
  } catch (err) {
    client.disconnect().catch(() => {});
    throw err;
  }
  return client;
}

export async function getBrowserTelegramClient({ forceRefresh = false } = {}) {
  const cfg = await fetchClientConfig(forceRefresh);
  if (!cfg || cfg.isDemo || !cfg.sessionString) {
    return null;
  }

  if (!forceRefresh && activeClient && activeSessionStr === cfg.sessionString) {
    if (!activeClient.connected) {
      await withTimeout(activeClient.connect(), 15000, 'Telegram reconnect timed out').catch(() => {});
    }
    if (activeClient.connected) {
      return activeClient;
    }
    const old = activeClient;
    activeClient = null;
    activeSessionStr = null;
    old.disconnect().catch(() => {});
  }

  if (connectingPromise) {
    return connectingPromise;
  }

  connectingPromise = (async () => {
    const latestCfg = await fetchClientConfig(forceRefresh);
    if (!latestCfg || latestCfg.isDemo || !latestCfg.sessionString) return null;
    if (activeClient) {
      await activeClient.disconnect().catch(() => {});
      activeClient = null;
      activeSessionStr = null;
    }
    const client = await createBrowserClient(latestCfg.sessionString);
    activeClient = client;
    activeSessionStr = latestCfg.sessionString;
    return client;
  })().finally(() => {
    connectingPromise = null;
  });

  return connectingPromise;
}

export async function resetBrowserTelegramClient() {
  if (resettingPromise) return resettingPromise;
  resettingPromise = (async () => {
    if (activeClient) {
      const old = activeClient;
      activeClient = null;
      activeSessionStr = null;
      await old.disconnect().catch(() => {});
    }
    return getBrowserTelegramClient({ forceRefresh: false });
  })().finally(() => {
    resettingPromise = null;
  });
  return resettingPromise;
}

export function clearBrowserTelegramState() {
  invalidateClientConfig();
  if (activeClient) {
    activeClient.disconnect().catch(() => {});
    activeClient = null;
    activeSessionStr = null;
  }
  if (pendingAuth?.client) {
    pendingAuth.client.disconnect().catch(() => {});
  }
  pendingAuth = null;
}

async function persistConnectedSessionDirect(client, phoneNumber) {
  const me = await client.getMe();
  const sessionStr = client.session.save();
  const username = me?.username ? `@${me.username}` : me?.firstName || 'Telegram User';
  const phone = phoneNumber || me?.phone || '';

  const res = await apiFetch('/account/telegram/save-session', {
    method: 'POST',
    body: {
      sessionString: sessionStr,
      username,
      phone,
    },
  });

  if (activeClient && activeClient !== client) {
    activeClient.disconnect().catch(() => {});
  }
  activeClient = client;
  activeSessionStr = sessionStr;
  invalidateClientConfig();
  return res;
}

export async function startPhoneAuthDirect(phoneNumber) {
  const cleanPhone = String(phoneNumber || '').trim();
  if (!cleanPhone.startsWith('+') || cleanPhone.length < 7) {
    throw new Error('Please enter a valid phone number with country code (e.g. +8801XXXXXXXXX)');
  }

  if (pendingAuth?.client) {
    await pendingAuth.client.disconnect().catch(() => {});
    pendingAuth = null;
  }

  const cfg = await fetchClientConfig(true);
  if (!cfg.apiId || !cfg.apiHash) {
    throw new Error('TELEGRAM_API_ID and TELEGRAM_API_HASH are not configured on the server.');
  }

  const client = await createBrowserClient('');
  const result = await client.sendCode(
    { apiId: Number(cfg.apiId), apiHash: cfg.apiHash },
    cleanPhone
  );

  pendingAuth = {
    client,
    phoneNumber: cleanPhone,
    phoneCodeHash: result.phoneCodeHash,
    createdAt: Date.now(),
  };

  return { ok: true, phoneNumber: cleanPhone };
}

export async function verifyPhoneCodeDirect(code) {
  if (!pendingAuth) {
    throw new Error('No pending verification session. Please send the code again.');
  }
  const cleanCode = String(code || '').trim();
  if (!cleanCode) {
    throw new Error('Verification code is required');
  }

  const { Api } = await loadGramJs();
  try {
    await pendingAuth.client.invoke(
      new Api.auth.SignIn({
        phoneNumber: pendingAuth.phoneNumber,
        phoneCodeHash: pendingAuth.phoneCodeHash,
        phoneCode: cleanCode,
      })
    );
    const info = await persistConnectedSessionDirect(pendingAuth.client, pendingAuth.phoneNumber);
    pendingAuth = null;
    return { connected: true, requires2FA: false, ...info };
  } catch (err) {
    const msg = err?.errorMessage || err?.message || '';
    if (msg.includes('SESSION_PASSWORD_NEEDED')) {
      return { connected: false, requires2FA: true };
    }
    throw new Error(msg || 'Invalid verification code');
  }
}

export async function verifyTwoFactorPasswordDirect(password) {
  if (!pendingAuth) {
    throw new Error('No pending 2FA session. Please start authentication again.');
  }
  if (!password) {
    throw new Error('2-Step Verification password is required');
  }

  const cfg = await fetchClientConfig();
  try {
    await pendingAuth.client.signInWithPassword(
      { apiId: Number(cfg.apiId), apiHash: cfg.apiHash },
      {
        password: async () => password,
        onError: (err) => {
          throw err;
        },
      }
    );
    const info = await persistConnectedSessionDirect(pendingAuth.client, pendingAuth.phoneNumber);
    pendingAuth = null;
    return { connected: true, ...info };
  } catch (err) {
    throw new Error(err?.errorMessage || err?.message || 'Invalid 2-Step Verification password');
  }
}

export async function disconnectTelegramDirect() {
  await apiFetch('/account/telegram/disconnect', { method: 'POST' });
  clearBrowserTelegramState();
  return { ok: true, connected: false };
}

function normalizeId(val) {
  return String(val ?? '').trim().replace(/^-100/, '').replace(/^-/, '');
}

export async function resolveEntityWithFallback(client, chatId, channelUsername = null) {
  if ((!chatId || chatId === 'me') && !channelUsername) {
    return 'me';
  }

  const { Api, bigInt } = await loadGramJs();

  if (channelUsername) {
    try {
      return await client.getEntity(channelUsername);
    } catch {
      // continue to chatId resolution
    }
  }

  const raw = String(chatId || '').trim();
  if (!raw || raw === 'me') return 'me';

  try {
    return await client.getEntity(raw);
  } catch {
    // ignore
  }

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

  throw new Error(
    `Could not resolve Telegram chat/channel (${raw}). Make sure your connected account is a member/admin of that channel.`
  );
}

export async function listUserChannelsDirect() {
  const client = await getBrowserTelegramClient();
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

    const canPost = isChannel
      ? Boolean(ent.creator || ent.adminRights?.postMessages || ent.megagroup)
      : true;
    if (!canPost) continue;

    const rawId = ent.id?.toString?.() ?? String(d.id);
    const canonicalId =
      isChannel && !rawId.startsWith('-100') ? `-100${normalizeId(rawId)}` : String(d.id);

    channels.push({
      id: canonicalId,
      title: d.title || ent.title || 'Unnamed Channel',
      username: ent.username ? `@${ent.username}` : null,
      isBroadcast: Boolean(ent.broadcast),
    });
  }

  return channels;
}

export async function setUserStorageTargetDirect({ chatId, chatTitle }) {
  const raw = String(chatId || 'me').trim();
  if (!raw || raw === 'me') {
    const res = await apiFetch('/account/telegram/storage-target', {
      method: 'POST',
      body: { chatId: 'me', chatTitle: 'Saved Messages', direct: true },
    });
    invalidateClientConfig();
    return res;
  }

  const client = await getBrowserTelegramClient();
  if (!client) {
    throw new Error('Connect your Telegram account first before selecting a channel');
  }

  const resolved = await resolveEntityWithFallback(client, raw);
  let canonicalId = raw;
  let resolvedTitle = chatTitle || raw;

  if (resolved && typeof resolved !== 'string') {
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

  const res = await apiFetch('/account/telegram/storage-target', {
    method: 'POST',
    body: { chatId: canonicalId, chatTitle: resolvedTitle, direct: true },
  });
  invalidateClientConfig();
  return res;
}

export function parseTelegramPostLink(url) {
  const raw = String(url || '').trim();
  const privMatch = raw.match(/(?:https?:\/\/)?t\.me\/c\/(\d+)\/(\d+)/i);
  if (privMatch) {
    return {
      isPrivate: true,
      channelNumericId: privMatch[1],
      messageId: parseInt(privMatch[2], 10),
    };
  }
  const pubMatch = raw.match(/(?:https?:\/\/)?t\.me\/([a-zA-Z0-9_]+)\/(\d+)/i);
  if (pubMatch) {
    return {
      isPrivate: false,
      username: pubMatch[1],
      messageId: parseInt(pubMatch[2], 10),
    };
  }
  return null;
}

function extractMediaMetadata(msg, fallbackName) {
  const doc = msg.media?.document;
  if (doc) {
    let fileName = fallbackName;
    let duration = 0;
    for (const attr of doc.attributes || []) {
      if (attr.className === 'DocumentAttributeFilename' && attr.fileName) {
        fileName = attr.fileName;
      } else if (attr.className === 'DocumentAttributeVideo' || attr.className === 'DocumentAttributeAudio') {
        duration = Math.round(Number(attr.duration || 0));
      }
    }
    const size = Number(doc.size?.toString?.() || doc.size || 0);
    const mimeType = doc.mimeType || 'application/octet-stream';
    if (!fileName || fileName === fallbackName) {
      const ext = mimeType.split('/')[1]?.split(';')[0] || 'bin';
      const firstLine = (msg.message || '').split('\n')[0].trim().slice(0, 50);
      fileName = firstLine ? `${firstLine}.${ext}` : `Telegram_Media_${msg.id}.${ext}`;
    }
    return { name: fileName, size, mimeType, duration };
  }

  if (msg.media?.photo) {
    const sizes = msg.media.photo.sizes || [];
    const largest = sizes[sizes.length - 1];
    const size = Number(largest?.size || (largest?.bytes ? largest.bytes.length : 102400));
    return {
      name: `Telegram_Photo_${msg.id}.jpg`,
      size,
      mimeType: 'image/jpeg',
      duration: 0,
    };
  }

  return null;
}

export async function importTelegramLinkDirect({ url, folderId }) {
  const parsed = parseTelegramPostLink(url);
  if (!parsed) {
    throw new Error('Invalid Telegram link. Use https://t.me/channel/123 or https://t.me/c/123456/78');
  }

  const client = await getBrowserTelegramClient();
  if (!client) {
    throw new Error('Please connect your Telegram account in Account Settings first');
  }

  const { Api, bigInt } = await loadGramJs();
  let entity;
  let tgChatId;
  let channelUsername = null;

  if (parsed.isPrivate) {
    entity = new Api.PeerChannel({ channelId: bigInt(parsed.channelNumericId) });
    tgChatId = `-100${parsed.channelNumericId}`;
  } else {
    entity = await client.getEntity(parsed.username);
    channelUsername = parsed.username;
    tgChatId = String(entity.id?.toString?.() || parsed.username);
  }

  const messages = await client.getMessages(entity, { ids: [parsed.messageId] });
  const msg = messages?.[0];
  if (!msg || !msg.media) {
    throw new Error('No downloadable/streamable media found in that Telegram post');
  }

  const meta = extractMediaMetadata(msg, `Telegram_Media_${parsed.messageId}`);
  if (!meta) {
    throw new Error('Unsupported Telegram post type (only videos, photos, audio, and documents are supported)');
  }

  const reg = await apiFetch('/files/register', {
    method: 'POST',
    body: {
      folderId: folderId || null,
      name: meta.name,
      mimeType: meta.mimeType,
      size: meta.size,
      duration: meta.duration,
      tgChatId,
      tgMessageId: parsed.messageId,
      tgChannelUsername: channelUsername,
      storageType: 'telegram_import',
      isImported: true,
    },
  });

  return {
    file: reg.file,
    sourceTitle: entity.title || channelUsername || 'Telegram Channel',
  };
}

export async function syncStorageChannelDirect({ folderId = null, limit = 50 }) {
  const cfg = await fetchClientConfig();
  const client = await getBrowserTelegramClient();
  if (!client) {
    throw new Error('Please connect your Telegram account in Account Settings first');
  }

  const targetChatId = cfg.storageChatId || 'me';
  const channelTitle = cfg.storageChatTitle || 'Saved Messages';
  const entity = await resolveEntityWithFallback(client, targetChatId);
  const messages = await client.getMessages(entity, {
    limit: Math.min(100, Math.max(1, Number(limit) || 50)),
  });

  const items = [];
  for (const msg of messages || []) {
    if (!msg || !msg.media) continue;
    const meta = extractMediaMetadata(msg, `Telegram_Media_${msg.id}`);
    if (!meta) continue;
    items.push({
      tgMessageId: Number(msg.id),
      name: meta.name,
      mimeType: meta.mimeType,
      size: meta.size,
      duration: meta.duration,
      createdAt: msg.date ? new Date(msg.date * 1000).toISOString() : new Date().toISOString(),
    });
  }

  return apiFetch('/files/register-batch', {
    method: 'POST',
    body: {
      folderId: folderId || null,
      tgChatId: targetChatId,
      channelTitle,
      items,
    },
  });
}

export async function deleteTelegramMessagesDirect(fileRows) {
  const tgFiles = (fileRows || []).filter((f) => {
    const msgId = Number(f?.tg_message_id);
    return f?.storage_type === 'telegram' && Number.isInteger(msgId) && msgId > 0;
  });

  if (tgFiles.length === 0) {
    return { deletedCount: 0, failedCount: 0, warning: null };
  }

  const client = await getBrowserTelegramClient().catch(() => null);
  if (!client) {
    return {
      deletedCount: 0,
      failedCount: tgFiles.length,
      warning: 'Telegram account is not connected, so files were removed from TeleDrive only.',
    };
  }

  const { FloodWaitError, sleep } = await loadGramJs();
  const groups = new Map();
  for (const f of tgFiles) {
    const chatKey = f.tg_chat_id && String(f.tg_chat_id).trim() ? String(f.tg_chat_id).trim() : 'me';
    const msgId = Number(f.tg_message_id);
    if (!groups.has(chatKey)) {
      groups.set(chatKey, {
        chatKey,
        channelUsername: f.tg_channel_username || null,
        messageIds: new Set(),
      });
    }
    groups.get(chatKey).messageIds.add(msgId);
  }

  let deletedCount = 0;
  let failedCount = 0;
  let lastError = null;

  for (const group of groups.values()) {
    const ids = Array.from(group.messageIds);
    let targetEntity;
    try {
      targetEntity = await resolveEntityWithFallback(client, group.chatKey, group.channelUsername);
    } catch (err) {
      failedCount += ids.length;
      lastError = err.message;
      continue;
    }

    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      let attempt = 0;
      let batchOk = false;

      while (attempt < 3 && !batchOk) {
        attempt += 1;
        try {
          await client.deleteMessages(targetEntity, batch, { revoke: true });
          deletedCount += batch.length;
          batchOk = true;
        } catch (err) {
          if (err instanceof FloodWaitError) {
            await sleep((Number(err.seconds || 1) + 1) * 1000);
            continue;
          }
          lastError = err.message || 'Telegram deleteMessages failed';
          if (attempt < 3) {
            if (!client.connected) {
              await client.connect().catch(() => {});
            }
            await sleep(1000 * attempt);
          }
        }
      }

      if (!batchOk) {
        failedCount += batch.length;
      }
    }
  }

  const warning =
    failedCount > 0
      ? `Removed from TeleDrive, but ${failedCount} file(s) could not be deleted from Telegram${lastError ? ` (${lastError})` : ''}.`
      : null;

  return { deletedCount, failedCount, warning };
}

export { loadGramJs, withTimeout };

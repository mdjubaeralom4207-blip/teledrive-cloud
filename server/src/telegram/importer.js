const bigInt = require('big-integer');
const { Api } = require('telegram');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db');
const { generateToken } = require('../crypto');
const { getClientForUser } = require('./manager');

function parseTelegramPostLink(url) {
  const raw = String(url || '').trim();
  // Private channel link: https://t.me/c/1234567890/42
  const privMatch = raw.match(/(?:https?:\/\/)?t\.me\/c\/(\d+)\/(\d+)/i);
  if (privMatch) {
    return {
      isPrivate: true,
      channelNumericId: privMatch[1],
      messageId: parseInt(privMatch[2], 10),
    };
  }
  // Public channel link: https://t.me/channel_name/42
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

async function importTelegramLink({ userId, url, folderId }) {
  const parsed = parseTelegramPostLink(url);
  if (!parsed) {
    throw new Error('Invalid Telegram link. Use https://t.me/channel/123 or https://t.me/c/123456/78');
  }

  const client = await getClientForUser(userId);
  if (!client) {
    throw new Error('Please connect your Telegram account in Account Settings first');
  }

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

  const db = getDb();
  const fileId = uuidv4();
  const shareToken = generateToken(12);
  const now = new Date().toISOString();

  await db.execute({
    sql: `INSERT INTO files (
      id, user_id, folder_id, name, mime_type, size, duration, storage_type,
      tg_chat_id, tg_message_id, tg_channel_username,
      is_imported, is_starred, is_trashed, share_token, share_access, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'telegram_import', ?, ?, ?, 1, 0, 0, ?, 'restricted', ?)`,
    args: [
      fileId,
      userId,
      folderId || null,
      meta.name,
      meta.mimeType,
      meta.size,
      meta.duration,
      tgChatId,
      parsed.messageId,
      channelUsername,
      shareToken,
      now,
    ],
  });

  const res = await db.execute({ sql: 'SELECT * FROM files WHERE id = ?', args: [fileId] });
  return {
    file: res.rows[0],
    sourceTitle: entity.title || channelUsername || 'Telegram Channel',
  };
}

module.exports = { importTelegramLink, parseTelegramPostLink };

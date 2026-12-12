const fs = require('fs');
const { sleep } = require('telegram/Helpers');
const { FloodWaitError } = require('telegram/errors');
const { getClientForUser, resolveEntityWithFallback } = require('./manager');

/**
 * Recursively collects a folder and all its descendant subfolder IDs using BFS.
 */
async function collectFolderTreeIds(db, userId, rootFolderIds) {
  const visited = new Set();
  let frontier = (rootFolderIds || []).filter(Boolean).map(String);
  let depth = 0;

  while (frontier.length > 0 && depth < 30) {
    depth += 1;
    const newIds = frontier.filter((id) => !visited.has(id));
    if (newIds.length === 0) break;
    newIds.forEach((id) => visited.add(id));

    const placeholders = newIds.map(() => '?').join(',');
    const res = await db.execute({
      sql: `SELECT id FROM folders WHERE user_id = ? AND parent_id IN (${placeholders})`,
      args: [userId, ...newIds],
    });
    frontier = res.rows.map((r) => String(r.id));
  }

  return Array.from(visited);
}

/**
 * Deletes Telegram messages in batches (grouped by chat) for uploaded/synced Telegram files.
 */
async function deleteTelegramMessagesForFiles(userId, fileRows) {
  const tgFiles = (fileRows || []).filter((f) => {
    const msgId = Number(f?.tg_message_id);
    return f?.storage_type === 'telegram' && Number.isInteger(msgId) && msgId > 0;
  });

  if (tgFiles.length === 0) {
    return { deletedCount: 0, failedCount: 0, warning: null };
  }

  const client = await getClientForUser(userId).catch((err) => {
    console.warn('[TelegramDelete] Failed to get client for user', userId, err.message);
    return null;
  });

  if (!client) {
    return {
      deletedCount: 0,
      failedCount: tgFiles.length,
      warning: 'Telegram account is not connected, so files were removed from TeleDrive only.',
    };
  }

  try {
    if (!client.connected) {
      await client.connect();
    }
  } catch (err) {
    console.warn('[TelegramDelete] Client connect failed:', err.message);
    return {
      deletedCount: 0,
      failedCount: tgFiles.length,
      warning: `Could not connect to Telegram (${err.message}), so files remain in Telegram.`,
    };
  }

  // Group message IDs by chat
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
      console.warn('[TelegramDelete] Failed to resolve chat', group.chatKey, err.message);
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
          console.warn(`[TelegramDelete] Batch delete attempt ${attempt} failed for ${group.chatKey}:`, lastError);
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

/**
 * Permanently deletes files from Telegram, local disk, and SQLite/Turso DB.
 */
async function permanentlyDeleteFiles(db, userId, fileRows, { skipTelegram = false } = {}) {
  const uniqueMap = new Map();
  for (const f of fileRows || []) {
    if (f && f.id && !uniqueMap.has(f.id)) {
      uniqueMap.set(f.id, f);
    }
  }
  const uniqueFiles = Array.from(uniqueMap.values());
  const telegramRefs = uniqueFiles
    .filter((f) => f?.storage_type === 'telegram' && Number.isInteger(Number(f?.tg_message_id)) && Number(f?.tg_message_id) > 0)
    .map((f) => ({
      tg_chat_id: f.tg_chat_id || 'me',
      tg_message_id: Number(f.tg_message_id),
      tg_channel_username: f.tg_channel_username || null,
      storage_type: f.storage_type,
    }));

  if (uniqueFiles.length === 0) {
    return {
      deletedFiles: 0,
      telegramDeleted: 0,
      telegramFailed: 0,
      telegramWarning: null,
      telegramRefs: [],
    };
  }

  const tgRes = skipTelegram
    ? { deletedCount: 0, failedCount: 0, warning: null }
    : await deleteTelegramMessagesForFiles(userId, uniqueFiles);

  for (const f of uniqueFiles) {
    if (f.storage_type === 'local' && f.local_path) {
      await fs.promises.unlink(f.local_path).catch(() => {});
    }
  }

  const ids = uniqueFiles.map((f) => f.id);
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const placeholders = batch.map(() => '?').join(',');
    await db.execute({ sql: `DELETE FROM file_shares WHERE file_id IN (${placeholders})`, args: batch });
    await db.execute({ sql: `DELETE FROM access_requests WHERE file_id IN (${placeholders})`, args: batch });
    await db.execute({
      sql: `DELETE FROM files WHERE user_id = ? AND id IN (${placeholders})`,
      args: [userId, ...batch],
    });
  }

  return {
    deletedFiles: uniqueFiles.length,
    telegramDeleted: tgRes.deletedCount,
    telegramFailed: tgRes.failedCount,
    telegramWarning: tgRes.warning,
    telegramRefs,
  };
}

module.exports = {
  collectFolderTreeIds,
  deleteTelegramMessagesForFiles,
  permanentlyDeleteFiles,
};

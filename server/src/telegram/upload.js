const fs = require('fs');
const os = require('os');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const mime = require('mime-types');
const { TELEGRAM_CHANNEL_ID } = require('../config');
const { getDb } = require('../db');
const { generateToken } = require('../crypto');
const { getClientForUser } = require('./manager');

const TMP_DIR = path.join(os.tmpdir(), 'teledrive-uploads');
const LOCAL_STORAGE_DIR = path.resolve(__dirname, '../../data/uploads');
fs.mkdirSync(TMP_DIR, { recursive: true });
fs.mkdirSync(LOCAL_STORAGE_DIR, { recursive: true });

const uploadJobs = new Map();

function sanitizeFileName(name) {
  return String(name || 'file').replace(/[\\/:*?"<>|]/g, '_').slice(0, 180) || 'file';
}

function initUpload({ userId, folderId, name, size, mimeType, totalChunks }) {
  const MAX_SIZE = 2 * 1024 * 1024 * 1024; // 2 GB
  if (size > MAX_SIZE) {
    throw new Error('File exceeds the 2.0 GB single-file limit');
  }
  const uploadId = uuidv4();
  const safeName = sanitizeFileName(name);
  const resolvedMime = mimeType || mime.lookup(safeName) || 'application/octet-stream';
  const tempPath = path.join(TMP_DIR, `${uploadId}-${safeName}`);

  // Create empty temp file
  fs.writeFileSync(tempPath, Buffer.alloc(0));

  const job = {
    uploadId,
    userId,
    folderId: folderId || null,
    name: safeName,
    size: Number(size) || 0,
    mimeType: resolvedMime,
    totalChunks: Number(totalChunks) || 1,
    receivedChunks: 0,
    tempPath,
    status: 'uploading', // uploading | finalizing | done | error | cancelled
    tgProgress: 0,
    error: null,
    file: null,
    createdAt: Date.now(),
  };

  uploadJobs.set(uploadId, job);
  return { uploadId, status: job.status };
}

async function appendChunk(uploadId, chunkIndex, buffer) {
  const job = uploadJobs.get(uploadId);
  if (!job) throw new Error('Upload session not found');
  if (job.status === 'cancelled') throw new Error('Upload was cancelled');

  await fs.promises.appendFile(job.tempPath, buffer);
  job.receivedChunks = Math.max(job.receivedChunks + 1, Number(chunkIndex) + 1);
  return {
    uploadId,
    receivedChunks: job.receivedChunks,
    totalChunks: job.totalChunks,
  };
}

async function resolveTargetChat(client) {
  if (TELEGRAM_CHANNEL_ID) {
    try {
      await client.getEntity(TELEGRAM_CHANNEL_ID);
      return TELEGRAM_CHANNEL_ID;
    } catch {
      // Fall back to user's Saved Messages if channel isn't accessible to this account
    }
  }
  return 'me';
}

async function finalizeJobAsync(job) {
  const db = getDb();
  const fileId = uuidv4();
  const shareToken = generateToken(12);
  const now = new Date().toISOString();
  const stat = await fs.promises.stat(job.tempPath);
  const actualSize = stat.size || job.size;

  try {
    const client = await getClientForUser(job.userId);

    if (client) {
      const targetChat = await resolveTargetChat(client);
      const isImage = job.mimeType.startsWith('image/');

      const sentMsg = await client.sendFile(targetChat, {
        file: job.tempPath,
        forceDocument: !isImage,
        caption: job.name,
        workers: 4,
        progressCallback: (progress) => {
          job.tgProgress = Math.min(99, Math.round(progress * 100));
        },
      });

      const tgChatId =
        targetChat === 'me'
          ? 'me'
          : String(sentMsg.chatId || sentMsg.peerId?.channelId || targetChat);

      await db.execute({
        sql: `INSERT INTO files (
          id, user_id, folder_id, name, mime_type, size, duration, storage_type,
          tg_chat_id, tg_message_id, is_imported, is_starred, is_trashed,
          share_token, share_access, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 'telegram', ?, ?, 0, 0, 0, ?, 'restricted', ?)`,
        args: [
          fileId,
          job.userId,
          job.folderId,
          job.name,
          job.mimeType,
          actualSize,
          tgChatId,
          sentMsg.id,
          shareToken,
          now,
        ],
      });

      await fs.promises.unlink(job.tempPath).catch(() => {});
    } else {
      // Local disk fallback when Telegram MTProto is not yet connected
      const destPath = path.join(LOCAL_STORAGE_DIR, `${fileId}-${job.name}`);
      try {
        await fs.promises.rename(job.tempPath, destPath);
      } catch {
        await fs.promises.copyFile(job.tempPath, destPath);
        await fs.promises.unlink(job.tempPath).catch(() => {});
      }

      await db.execute({
        sql: `INSERT INTO files (
          id, user_id, folder_id, name, mime_type, size, duration, storage_type,
          local_path, is_imported, is_starred, is_trashed,
          share_token, share_access, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 'local', ?, 0, 0, 0, ?, 'restricted', ?)`,
        args: [
          fileId,
          job.userId,
          job.folderId,
          job.name,
          job.mimeType,
          actualSize,
          destPath,
          shareToken,
          now,
        ],
      });
    }

    const rowRes = await db.execute({ sql: 'SELECT * FROM files WHERE id = ?', args: [fileId] });
    job.tgProgress = 100;
    job.status = 'done';
    job.file = rowRes.rows[0];
  } catch (err) {
    console.error('[Upload] Finalize failed:', err);
    job.status = 'error';
    job.error = err.message || 'Cloud upload failed';
    await fs.promises.unlink(job.tempPath).catch(() => {});
  }
}

async function completeUpload(uploadId) {
  const job = uploadJobs.get(uploadId);
  if (!job) throw new Error('Upload session not found');
  if (job.status === 'done') return { uploadId, status: 'done', file: job.file };
  if (job.status === 'finalizing') return { uploadId, status: 'finalizing', tgProgress: job.tgProgress };

  job.status = 'finalizing';
  job.tgProgress = 5;

  // Start transfer asynchronously so large files never hit HTTP request timeout
  finalizeJobAsync(job);

  return { uploadId, status: job.status, tgProgress: job.tgProgress };
}

function getUploadStatus(uploadId) {
  const job = uploadJobs.get(uploadId);
  if (!job) return null;
  return {
    uploadId: job.uploadId,
    status: job.status,
    tgProgress: job.tgProgress,
    error: job.error,
    file: job.file,
  };
}

async function cancelUpload(uploadId) {
  const job = uploadJobs.get(uploadId);
  if (!job) return;
  job.status = 'cancelled';
  await fs.promises.unlink(job.tempPath).catch(() => {});
  uploadJobs.delete(uploadId);
}

module.exports = {
  initUpload,
  appendChunk,
  completeUpload,
  getUploadStatus,
  cancelUpload,
};

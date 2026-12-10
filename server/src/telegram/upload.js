const fs = require('fs');
const os = require('os');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const mime = require('mime-types');
const { Api } = require('telegram');
const { readBigIntFromBuffer, generateRandomBytes, sleep } = require('telegram/Helpers');
const { FloodWaitError } = require('telegram/errors');
const { TELEGRAM_CHANNEL_ID } = require('../config');
const { getDb } = require('../db');
const { generateToken } = require('../crypto');
const { getClientForUser, resolveEntityWithFallback } = require('./manager');

const TMP_DIR = path.join(os.tmpdir(), 'teledrive-uploads');
const LOCAL_STORAGE_DIR = path.resolve(__dirname, '../../data/uploads');
fs.mkdirSync(TMP_DIR, { recursive: true });
fs.mkdirSync(LOCAL_STORAGE_DIR, { recursive: true });

const TG_PART_SIZE = 512 * 1024; // 512 KB per MTProto part
const DEFAULT_HTTP_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB (8 * 512 KB)
const LARGE_FILE_THRESHOLD = 10 * 1024 * 1024; // 10 MB
const MTPROTO_PART_WORKERS = 2;
const MAX_CONCURRENT_CHUNKS = 2;

let activeChunkCount = 0;
const chunkWaitQueue = [];

function acquireChunkSlot() {
  if (activeChunkCount < MAX_CONCURRENT_CHUNKS) {
    activeChunkCount += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => chunkWaitQueue.push(resolve));
}

function releaseChunkSlot() {
  if (chunkWaitQueue.length > 0) {
    const next = chunkWaitQueue.shift();
    next();
  } else {
    activeChunkCount = Math.max(0, activeChunkCount - 1);
  }
}

const uploadJobs = new Map();
const fingerprintToUploadId = new Map(); // `${userId}:${fingerprint}` -> uploadId

// Prune finished/errored jobs after 30 mins; keep interrupted resumable jobs up to 12 hours
setInterval(() => {
  const now = Date.now();
  const doneCutoff = now - 30 * 60 * 1000;
  const resumeCutoff = now - 12 * 60 * 60 * 1000;
  for (const [id, job] of uploadJobs.entries()) {
    const isFinished = job.status !== 'uploading' && job.status !== 'finalizing';
    if ((isFinished && job.createdAt < doneCutoff) || job.createdAt < resumeCutoff) {
      if (job.fpKey) fingerprintToUploadId.delete(job.fpKey);
      if (job.tempPath) fs.promises.unlink(job.tempPath).catch(() => {});
      uploadJobs.delete(id);
    }
  }
}, 5 * 60 * 1000).unref();

function sanitizeFileName(name) {
  return String(name || 'file').replace(/[\\/:*?"<>|]/g, '_').slice(0, 180) || 'file';
}

async function resolveUserTargetChatId(userId) {
  const db = getDb();
  const res = await db.execute({
    sql: 'SELECT tg_storage_chat_id FROM users WHERE id = ?',
    args: [userId],
  });
  const saved = res.rows[0]?.tg_storage_chat_id;
  if (saved && saved.trim()) return saved.trim();
  if (TELEGRAM_CHANNEL_ID) return TELEGRAM_CHANNEL_ID;
  return 'me';
}

async function initUpload({ userId, folderId, name, size, mimeType, totalChunks, chunkSize, fingerprint, thumbnail, duration }) {
  const MAX_SIZE = 2 * 1024 * 1024 * 1024; // 2 GB
  const numSize = Number(size) || 0;
  if (numSize > MAX_SIZE) {
    throw new Error('File exceeds the 2.0 GB single-file limit');
  }

  const safeThumb = typeof thumbnail === 'string' && thumbnail.startsWith('data:image/') && thumbnail.length <= 85000 ? thumbnail : null;
  const safeDuration = Math.max(0, Math.round(Number(duration) || 0));
  const fpKey = fingerprint ? `${userId}:${String(fingerprint).slice(0, 200)}` : null;

  // Resumable Upload check
  if (fpKey && fingerprintToUploadId.has(fpKey)) {
    const existingId = fingerprintToUploadId.get(fpKey);
    const existing = uploadJobs.get(existingId);
    if (existing && existing.userId === userId && existing.status === 'uploading') {
      if (safeThumb && !existing.thumbnail) existing.thumbnail = safeThumb;
      if (safeDuration && !existing.duration) existing.duration = safeDuration;
      return {
        uploadId: existing.uploadId,
        status: existing.status,
        mode: existing.mode,
        resumed: true,
        uploadedChunks: Array.from(existing.receivedChunks),
      };
    }
    fingerprintToUploadId.delete(fpKey);
  }

  const uploadId = uuidv4();
  const safeName = sanitizeFileName(name);
  const resolvedMime = mimeType || mime.lookup(safeName) || 'application/octet-stream';
  const effectiveChunkSize = Number(chunkSize) || DEFAULT_HTTP_CHUNK_SIZE;

  const client = await getClientForUser(userId);
  const canStreamDirect = Boolean(client) && numSize > 0 && effectiveChunkSize % TG_PART_SIZE === 0;

  if (canStreamDirect) {
    const fileId = readBigIntFromBuffer(generateRandomBytes(8), true, true);
    const totalParts = Math.max(1, Math.ceil(numSize / TG_PART_SIZE));
    const isLarge = numSize > LARGE_FILE_THRESHOLD;
    const partsPerHttpChunk = Math.max(1, Math.round(effectiveChunkSize / TG_PART_SIZE));
    const targetChatId = await resolveUserTargetChatId(userId);

    const job = {
      uploadId,
      fpKey,
      mode: 'telegram_direct',
      userId,
      folderId: folderId || null,
      name: safeName,
      size: numSize,
      mimeType: resolvedMime,
      thumbnail: safeThumb,
      duration: safeDuration,
      chunkSize: effectiveChunkSize,
      totalChunks: Number(totalChunks) || 1,
      receivedChunks: new Set(),
      fileId,
      totalParts,
      isLarge,
      partsPerHttpChunk,
      uploadedParts: new Set(),
      targetChatId,
      status: 'uploading',
      tgProgress: 0,
      error: null,
      file: null,
      createdAt: Date.now(),
    };

    uploadJobs.set(uploadId, job);
    if (fpKey) fingerprintToUploadId.set(fpKey, uploadId);
    return { uploadId, status: job.status, mode: job.mode, resumed: false, uploadedChunks: [] };
  }

  // Local fallback (when Telegram is disconnected or 0-byte file)
  const tempPath = path.join(TMP_DIR, `${uploadId}-${safeName}`);
  await fs.promises.writeFile(tempPath, Buffer.alloc(0));

  const job = {
    uploadId,
    fpKey,
    mode: 'local',
    userId,
    folderId: folderId || null,
    name: safeName,
    size: numSize,
    mimeType: resolvedMime,
    thumbnail: safeThumb,
    duration: safeDuration,
    chunkSize: effectiveChunkSize,
    totalChunks: Number(totalChunks) || 1,
    receivedChunks: new Set(),
    tempPath,
    status: 'uploading',
    tgProgress: 0,
    error: null,
    file: null,
    createdAt: Date.now(),
  };

  uploadJobs.set(uploadId, job);
  if (fpKey) fingerprintToUploadId.set(fpKey, uploadId);
  return { uploadId, status: job.status, mode: job.mode, resumed: false, uploadedChunks: [] };
}

async function sendTelegramPartWithRetry(client, requestObj) {
  let attempt = 0;
  while (true) {
    attempt += 1;
    let sender;
    try {
      sender = await client.getSender(client.session.dcId);
      await sender.send(requestObj);
      return;
    } catch (err) {
      if (err instanceof FloodWaitError) {
        const waitMs = (Number(err.seconds || 1) + 1) * 1000;
        await sleep(waitMs);
        continue;
      }
      if (attempt < 5) {
        if (!client.connected) {
          await client.connect().catch(() => {});
        }
        await sleep(1000 * attempt);
        continue;
      }
      throw err;
    }
  }
}

async function appendChunk(uploadId, chunkIndex, buffer, userId = null) {
  const job = uploadJobs.get(uploadId);
  if (!job) {
    const err = new Error('Upload session not found');
    err.code = 'SESSION_EXPIRED';
    throw err;
  }
  if (userId && job.userId !== userId) {
    const err = new Error('Access denied');
    err.status = 403;
    throw err;
  }
  if (job.status === 'cancelled') throw new Error('Upload was cancelled');

  const idx = Number(chunkIndex) || 0;

  if (job.mode === 'telegram_direct') {
    await acquireChunkSlot();
    try {
      const client = await getClientForUser(job.userId);
      if (!client) {
        throw new Error('Telegram connection lost. Reconnect in Account Settings.');
      }

      const basePartIndex = idx * job.partsPerHttpChunk;
      const slices = [];
      for (let offset = 0, subIdx = 0; offset < buffer.length; offset += TG_PART_SIZE, subIdx += 1) {
        const partBytes = buffer.subarray(offset, Math.min(offset + TG_PART_SIZE, buffer.length));
        slices.push({
          filePart: basePartIndex + subIdx,
          bytes: partBytes,
        });
      }

      // Upload 512 KB parts in batches of MTPROTO_PART_WORKERS (2 parallel workers)
      for (let i = 0; i < slices.length; i += MTPROTO_PART_WORKERS) {
        if (job.status === 'cancelled') throw new Error('Upload was cancelled');
        const batch = slices.slice(i, i + MTPROTO_PART_WORKERS);
        await Promise.all(
          batch.map(async ({ filePart, bytes }) => {
            const reqObj = job.isLarge
              ? new Api.upload.SaveBigFilePart({
                  fileId: job.fileId,
                  filePart,
                  fileTotalParts: job.totalParts,
                  bytes,
                })
              : new Api.upload.SaveFilePart({
                  fileId: job.fileId,
                  filePart,
                  bytes,
                });
            await sendTelegramPartWithRetry(client, reqObj);
            job.uploadedParts.add(filePart);
          })
        );
      }

      job.receivedChunks.add(idx);
      job.tgProgress = Math.min(99, Math.round((job.uploadedParts.size / job.totalParts) * 100));

      return {
        uploadId,
        receivedChunks: job.receivedChunks.size,
        totalChunks: job.totalChunks,
        tgProgress: job.tgProgress,
      };
    } finally {
      releaseChunkSlot();
    }
  }

  // Local mode: positional write at exact chunk offset so retries never corrupt file
  const byteOffset = idx * job.chunkSize;
  const fh = await fs.promises.open(job.tempPath, 'r+');
  try {
    await fh.write(buffer, 0, buffer.length, byteOffset);
  } finally {
    await fh.close();
  }

  job.receivedChunks.add(idx);
  return {
    uploadId,
    receivedChunks: job.receivedChunks.size,
    totalChunks: job.totalChunks,
    tgProgress: Math.round((job.receivedChunks.size / job.totalChunks) * 100),
  };
}

async function completeUpload(uploadId, userId = null) {
  const job = uploadJobs.get(uploadId);
  if (!job) throw new Error('Upload session not found');
  if (userId && job.userId !== userId) {
    const err = new Error('Access denied');
    err.status = 403;
    throw err;
  }
  if (job.status === 'done') return { uploadId, status: 'done', file: job.file };

  job.status = 'finalizing';
  const db = getDb();
  const fileId = uuidv4();
  const shareToken = generateToken(12);
  const now = new Date().toISOString();

  try {
    if (job.mode === 'telegram_direct') {
      const client = await getClientForUser(job.userId);
      if (!client) throw new Error('Telegram account disconnected before completion');

      let targetEntity = 'me';
      let tgChatId = 'me';
      if (job.targetChatId && job.targetChatId !== 'me') {
        try {
          targetEntity = await resolveEntityWithFallback(client, job.targetChatId);
          tgChatId = job.targetChatId;
        } catch (err) {
          console.warn('[Upload] Target channel unavailable, falling back to Saved Messages:', err.message);
          targetEntity = 'me';
          tgChatId = 'me';
        }
      }

      const fileHandle = job.isLarge
        ? new Api.InputFileBig({
            id: job.fileId,
            parts: job.totalParts,
            name: job.name,
          })
        : new Api.InputFile({
            id: job.fileId,
            parts: job.totalParts,
            name: job.name,
            md5Checksum: '',
          });

      let sentMsg = null;
      let sendAttempt = 0;
      while (true) {
        sendAttempt += 1;
        try {
          sentMsg = await client.sendFile(targetEntity, {
            file: fileHandle,
            forceDocument: true,
            mimeType: job.mimeType,
            attributes: [new Api.DocumentAttributeFilename({ fileName: job.name })],
            caption: job.name,
          });
          break;
        } catch (sendErr) {
          if (sendErr instanceof FloodWaitError) {
            await sleep((Number(sendErr.seconds || 1) + 1) * 1000);
            continue;
          }
          if (sendAttempt < 3) {
            if (!client.connected) {
              await client.connect().catch(() => {});
            }
            await sleep(1500 * sendAttempt);
            continue;
          }
          throw sendErr;
        }
      }

      const actualSize = Number(sentMsg.media?.document?.size?.toString?.() || job.size);

      await db.execute({
        sql: `INSERT INTO files (
          id, user_id, folder_id, name, mime_type, size, duration, thumbnail, storage_type,
          tg_chat_id, tg_message_id, is_imported, is_starred, is_trashed,
          share_token, share_access, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'telegram', ?, ?, 0, 0, 0, ?, 'restricted', ?)`,
        args: [
          fileId,
          job.userId,
          job.folderId,
          job.name,
          job.mimeType,
          actualSize,
          job.duration || 0,
          job.thumbnail || null,
          tgChatId,
          sentMsg.id,
          shareToken,
          now,
        ],
      });
    } else {
      const stat = await fs.promises.stat(job.tempPath);
      const actualSize = stat.size ?? job.size;
      const destPath = path.join(LOCAL_STORAGE_DIR, `${fileId}-${job.name}`);

      try {
        await fs.promises.rename(job.tempPath, destPath);
      } catch {
        await fs.promises.copyFile(job.tempPath, destPath);
        await fs.promises.unlink(job.tempPath).catch(() => {});
      }

      await db.execute({
        sql: `INSERT INTO files (
          id, user_id, folder_id, name, mime_type, size, duration, thumbnail, storage_type,
          local_path, is_imported, is_starred, is_trashed,
          share_token, share_access, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'local', ?, 0, 0, 0, ?, 'restricted', ?)`,
        args: [
          fileId,
          job.userId,
          job.folderId,
          job.name,
          job.mimeType,
          actualSize,
          job.duration || 0,
          job.thumbnail || null,
          destPath,
          shareToken,
          now,
        ],
      });
    }

    if (job.fpKey) fingerprintToUploadId.delete(job.fpKey);
    const rowRes = await db.execute({ sql: 'SELECT * FROM files WHERE id = ?', args: [fileId] });
    job.tgProgress = 100;
    job.status = 'done';
    job.file = rowRes.rows[0];
    return { uploadId, status: 'done', file: job.file };
  } catch (err) {
    console.error('[Upload] Complete failed:', err);
    job.status = 'error';
    job.error = err.message || 'Cloud upload failed';
    if (job.tempPath) {
      await fs.promises.unlink(job.tempPath).catch(() => {});
    }
    throw err;
  }
}

function getUploadStatus(uploadId, userId = null) {
  const job = uploadJobs.get(uploadId);
  if (!job) return null;
  if (userId && job.userId !== userId) return null;
  return {
    uploadId: job.uploadId,
    status: job.status,
    tgProgress: job.tgProgress,
    error: job.error,
    file: job.file,
  };
}

async function cancelUpload(uploadId, userId = null) {
  const job = uploadJobs.get(uploadId);
  if (!job) return;
  if (userId && job.userId !== userId) {
    const err = new Error('Access denied');
    err.status = 403;
    throw err;
  }
  job.status = 'cancelled';
  if (job.fpKey) fingerprintToUploadId.delete(job.fpKey);
  if (job.tempPath) {
    await fs.promises.unlink(job.tempPath).catch(() => {});
  }
  uploadJobs.delete(uploadId);
}

module.exports = {
  initUpload,
  appendChunk,
  completeUpload,
  getUploadStatus,
  cancelUpload,
};

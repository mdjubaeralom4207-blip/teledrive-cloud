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
const { getClientForUser, resetClientForUser, resolveEntityWithFallback } = require('./manager');

const TMP_DIR = path.join(os.tmpdir(), 'teledrive-uploads');
const LOCAL_STORAGE_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), 'teledrive-data-uploads')
  : path.resolve(__dirname, '../../data/uploads');
try {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.mkdirSync(LOCAL_STORAGE_DIR, { recursive: true });
} catch {
  // May run on read-only filesystem during static init; directories are created lazily when needed
}

const TG_PART_SIZE = 512 * 1024; // 512 KB per MTProto part
const DEFAULT_HTTP_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB (8 * 512 KB)
const LARGE_FILE_THRESHOLD = 10 * 1024 * 1024; // 10 MB
const MTPROTO_PART_WORKERS = 2;
const MAX_CONCURRENT_CHUNKS = 10;
const MTPROTO_PART_TIMEOUT_MS = 30 * 1000;
const MTPROTO_SEND_FILE_TIMEOUT_MS = 45 * 1000;
const MTPROTO_ENTITY_TIMEOUT_MS = 20 * 1000;
const MAX_INLINE_FLOOD_WAIT_SEC = 15;
const CHUNK_SLOT_WAIT_TIMEOUT_MS = 45 * 1000;

let activeChunkCount = 0;
const chunkWaitQueue = [];
const userFloodWaitUntil = new Map(); // userId -> epochMs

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

function createAbortError() {
  const err = new Error('Upload request aborted');
  err.code = 'CLIENT_ABORTED';
  err.status = 499;
  return err;
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

function sleepAbortable(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    let timer = null;
    const onAbort = () => {
      if (timer) clearTimeout(timer);
      reject(createAbortError());
    };
    timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function formatWaitTime(totalSec) {
  const sec = Math.max(1, Math.ceil(Number(totalSec) || 1));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (mins < 60) return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h`;
}

function extractFloodWaitSeconds(err) {
  if (err instanceof FloodWaitError && Number(err.seconds) > 0) {
    return Math.ceil(Number(err.seconds));
  }
  const msg = String(err?.errorMessage || err?.message || '');
  const match = msg.match(/FLOOD_WAIT_(\d+)/i);
  if (match) {
    return Math.max(1, parseInt(match[1], 10));
  }
  if (err?.errorMessage === 'FLOOD_WAIT' && Number(err?.seconds) > 0) {
    return Math.ceil(Number(err.seconds));
  }
  return null;
}

function createFloodWaitHttpError(seconds) {
  const safeSec = Math.max(1, Math.ceil(Number(seconds) || 1));
  const err = new Error(
    `Telegram rate limit reached. Please wait ${formatWaitTime(safeSec)} before uploading again.`
  );
  err.status = 429;
  err.code = 'FLOOD_WAIT';
  err.retryAfter = safeSec;
  return err;
}

function recordFloodWait(userId, seconds) {
  const safeSec = Math.max(1, Math.ceil(Number(seconds) || 1));
  const until = Date.now() + safeSec * 1000;
  const existing = userFloodWaitUntil.get(userId) || 0;
  if (until > existing) {
    userFloodWaitUntil.set(userId, until);
  }
}

function assertNoActiveFloodWait(userId) {
  const until = userFloodWaitUntil.get(userId);
  if (!until) return;
  const remainingMs = until - Date.now();
  if (remainingMs <= 0) {
    userFloodWaitUntil.delete(userId);
    return;
  }
  throw createFloodWaitHttpError(Math.ceil(remainingMs / 1000));
}

function acquireChunkSlot(signal = null) {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  if (activeChunkCount < MAX_CONCURRENT_CHUNKS) {
    activeChunkCount += 1;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const waiter = {
      resolve,
      reject,
      settled: false,
      timer: null,
      signal,
      onAbort: null,
    };

    const cleanup = () => {
      if (waiter.timer) {
        clearTimeout(waiter.timer);
        waiter.timer = null;
      }
      if (waiter.signal && waiter.onAbort) {
        waiter.signal.removeEventListener('abort', waiter.onAbort);
        waiter.onAbort = null;
      }
      const idx = chunkWaitQueue.indexOf(waiter);
      if (idx !== -1) chunkWaitQueue.splice(idx, 1);
    };

    waiter.timer = setTimeout(() => {
      if (waiter.settled) return;
      waiter.settled = true;
      cleanup();
      const err = new Error('Upload server is busy. Retrying shortly...');
      err.status = 503;
      err.code = 'SERVER_BUSY';
      waiter.reject(err);
    }, CHUNK_SLOT_WAIT_TIMEOUT_MS);

    if (signal) {
      waiter.onAbort = () => {
        if (waiter.settled) return;
        waiter.settled = true;
        cleanup();
        waiter.reject(createAbortError());
      };
      signal.addEventListener('abort', waiter.onAbort, { once: true });
    }

    chunkWaitQueue.push(waiter);
  });
}

function releaseChunkSlot() {
  while (chunkWaitQueue.length > 0) {
    const next = chunkWaitQueue.shift();
    if (!next || next.settled) continue;
    next.settled = true;
    if (next.timer) {
      clearTimeout(next.timer);
      next.timer = null;
    }
    if (next.signal && next.onAbort) {
      next.signal.removeEventListener('abort', next.onAbort);
      next.onAbort = null;
    }
    next.resolve();
    return;
  }
  activeChunkCount = Math.max(0, activeChunkCount - 1);
}

const uploadJobs = new Map();
const fingerprintToUploadId = new Map(); // `${userId}:${fingerprint}` -> uploadId

// Prune finished/errored jobs after 30 mins; keep interrupted resumable jobs up to 12 hours
setInterval(() => {
  const now = Date.now();
  const doneCutoff = now - 30 * 60 * 1000;
  const resumeCutoff = now - 12 * 60 * 60 * 1000;
  for (const [uid, until] of userFloodWaitUntil.entries()) {
    if (until <= now) {
      userFloodWaitUntil.delete(uid);
    }
  }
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

  assertNoActiveFloodWait(userId);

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
  await fs.promises.mkdir(TMP_DIR, { recursive: true });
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

async function sendTelegramPartWithRetry(userId, clientRef, requestObj, signal = null) {
  let attempt = 0;
  let inlineFloodCount = 0;
  while (true) {
    throwIfAborted(signal);
    assertNoActiveFloodWait(userId);
    try {
      await withTimeout(
        (async () => {
          const sender = await clientRef.client.getSender(clientRef.client.session.dcId);
          return sender.send(requestObj);
        })(),
        MTPROTO_PART_TIMEOUT_MS,
        'Telegram part upload timed out'
      );
      return;
    } catch (err) {
      if (err?.code === 'CLIENT_ABORTED' || err?.code === 'FLOOD_WAIT') {
        throw err;
      }
      const floodSec = extractFloodWaitSeconds(err);
      if (floodSec !== null) {
        if (floodSec > MAX_INLINE_FLOOD_WAIT_SEC || inlineFloodCount >= 2) {
          recordFloodWait(userId, floodSec);
          throw createFloodWaitHttpError(floodSec);
        }
        inlineFloodCount += 1;
        await sleepAbortable((floodSec + 1) * 1000, signal);
        continue;
      }
      attempt += 1;
      if (attempt < 3) {
        throwIfAborted(signal);
        const freshClient = await resetClientForUser(userId);
        if (!freshClient) {
          throw new Error('Telegram connection lost. Reconnect in Account Settings.');
        }
        clientRef.client = freshClient;
        await sleepAbortable(1000 * attempt, signal);
        continue;
      }
      if (err?.code === 'MTPROTO_TIMEOUT') {
        const timeoutErr = new Error('Telegram upload timed out. Please try again.');
        timeoutErr.status = 504;
        timeoutErr.code = 'TG_TIMEOUT';
        throw timeoutErr;
      }
      throw err;
    }
  }
}

async function appendChunk(uploadId, chunkIndex, buffer, userId = null, signal = null) {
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
    throwIfAborted(signal);
    assertNoActiveFloodWait(job.userId);
    await acquireChunkSlot(signal);
    try {
      throwIfAborted(signal);
      const client = await getClientForUser(job.userId);
      if (!client) {
        throw new Error('Telegram connection lost. Reconnect in Account Settings.');
      }
      const clientRef = { client };

      const basePartIndex = idx * job.partsPerHttpChunk;
      const slices = [];
      for (let offset = 0, subIdx = 0; offset < buffer.length; offset += TG_PART_SIZE, subIdx += 1) {
        const partBytes = buffer.subarray(offset, Math.min(offset + TG_PART_SIZE, buffer.length));
        slices.push({
          filePart: basePartIndex + subIdx,
          bytes: partBytes,
        });
      }

      // Upload 512 KB parts in adaptive batches (2 workers when <=4 chunks active, 1 when 5-10 active)
      const partWorkers = activeChunkCount > 4 ? 1 : MTPROTO_PART_WORKERS;
      for (let i = 0; i < slices.length; i += partWorkers) {
        throwIfAborted(signal);
        if (job.status === 'cancelled') throw new Error('Upload was cancelled');
        const batch = slices.slice(i, i + partWorkers);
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
            await sendTelegramPartWithRetry(job.userId, clientRef, reqObj, signal);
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

async function completeUpload(uploadId, userId = null, signal = null) {
  const job = uploadJobs.get(uploadId);
  if (!job) throw new Error('Upload session not found');
  if (userId && job.userId !== userId) {
    const err = new Error('Access denied');
    err.status = 403;
    throw err;
  }
  if (job.status === 'done') return { uploadId, status: 'done', file: job.file };
  if (job.status === 'finalizing') {
    const err = new Error('Upload is already finalizing. Please wait a moment.');
    err.status = 409;
    err.code = 'FINALIZING';
    throw err;
  }
  throwIfAborted(signal);
  if (job.mode === 'telegram_direct') {
    assertNoActiveFloodWait(job.userId);
  }

  job.status = 'finalizing';
  const db = getDb();
  const fileId = uuidv4();
  const shareToken = generateToken(12);
  const now = new Date().toISOString();

  try {
    if (job.mode === 'telegram_direct') {
      let client = await getClientForUser(job.userId);
      if (!client) throw new Error('Telegram account disconnected before completion');

      let targetEntity = 'me';
      let tgChatId = 'me';
      if (job.targetChatId && job.targetChatId !== 'me') {
        try {
          targetEntity = await withTimeout(
            resolveEntityWithFallback(client, job.targetChatId),
            MTPROTO_ENTITY_TIMEOUT_MS,
            'Telegram channel lookup timed out'
          );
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
      let inlineFloodCount = 0;
      while (true) {
        throwIfAborted(signal);
        assertNoActiveFloodWait(job.userId);
        try {
          sentMsg = await withTimeout(
            client.sendFile(targetEntity, {
              file: fileHandle,
              forceDocument: true,
              mimeType: job.mimeType,
              attributes: [new Api.DocumentAttributeFilename({ fileName: job.name })],
              caption: job.name,
            }),
            MTPROTO_SEND_FILE_TIMEOUT_MS,
            'Telegram finalize timed out'
          );
          break;
        } catch (sendErr) {
          if (sendErr?.code === 'CLIENT_ABORTED' || sendErr?.code === 'FLOOD_WAIT') {
            throw sendErr;
          }
          const floodSec = extractFloodWaitSeconds(sendErr);
          if (floodSec !== null) {
            if (floodSec > MAX_INLINE_FLOOD_WAIT_SEC || inlineFloodCount >= 2) {
              recordFloodWait(job.userId, floodSec);
              throw createFloodWaitHttpError(floodSec);
            }
            inlineFloodCount += 1;
            await sleepAbortable((floodSec + 1) * 1000, signal);
            continue;
          }
          sendAttempt += 1;
          if (sendAttempt < 2) {
            throwIfAborted(signal);
            const fresh = await resetClientForUser(job.userId);
            if (!fresh) {
              throw new Error('Telegram account disconnected before completion');
            }
            client = fresh;
            if (tgChatId && tgChatId !== 'me') {
              try {
                targetEntity = await withTimeout(
                  resolveEntityWithFallback(client, tgChatId),
                  MTPROTO_ENTITY_TIMEOUT_MS,
                  'Telegram channel lookup timed out'
                );
              } catch {
                targetEntity = 'me';
                tgChatId = 'me';
              }
            }
            await sleepAbortable(1500 * sendAttempt, signal);
            continue;
          }
          if (sendErr?.code === 'MTPROTO_TIMEOUT') {
            const timeoutErr = new Error('Telegram finalize timed out. Please try again.');
            timeoutErr.status = 504;
            timeoutErr.code = 'TG_TIMEOUT';
            throw timeoutErr;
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
      await fs.promises.mkdir(LOCAL_STORAGE_DIR, { recursive: true });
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
    const isRetryable =
      err?.code === 'FLOOD_WAIT' ||
      err?.code === 'TG_TIMEOUT' ||
      err?.code === 'CLIENT_ABORTED' ||
      err?.status === 429 ||
      err?.status === 503 ||
      err?.status === 504;
    if (isRetryable) {
      job.status = 'uploading';
    } else {
      job.status = 'error';
      job.error = err.message || 'Cloud upload failed';
      if (job.tempPath) {
        await fs.promises.unlink(job.tempPath).catch(() => {});
      }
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

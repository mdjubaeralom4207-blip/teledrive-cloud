import { apiFetch } from '../api/client';
import {
  fetchClientConfig,
  getBrowserTelegramClient,
  loadGramJs,
  resetBrowserTelegramClient,
  resolveEntityWithFallback,
  withTimeout,
} from './browserClient';

const TG_PART_SIZE = 512 * 1024; // 512 KB per MTProto part
const LARGE_FILE_THRESHOLD = 10 * 1024 * 1024; // 10 MB
const MTPROTO_PART_TIMEOUT_MS = 35 * 1000;
const MTPROTO_SEND_FILE_TIMEOUT_MS = 45 * 1000;
const MTPROTO_ENTITY_TIMEOUT_MS = 20 * 1000;
const MAX_INLINE_FLOOD_WAIT_SEC = 20;

const resumeMap = new Map(); // fingerprint -> { fileId, totalParts, isLarge, uploadedParts: Set, createdAt }

function sanitizeFileName(name) {
  return String(name || 'file').replace(/[\\/:*?"<>|]/g, '_').slice(0, 180) || 'file';
}

function extractFloodWaitSeconds(err, FloodWaitError) {
  if (FloodWaitError && err instanceof FloodWaitError && Number(err.seconds) > 0) {
    return Math.ceil(Number(err.seconds));
  }
  const msg = String(err?.errorMessage || err?.message || '');
  const match = msg.match(/FLOOD_WAIT_(\d+)/i);
  if (match) return Math.max(1, parseInt(match[1], 10));
  if (err?.errorMessage === 'FLOOD_WAIT' && Number(err?.seconds) > 0) {
    return Math.ceil(Number(err.seconds));
  }
  return null;
}

export function cancelDirectUploadFingerprint(fingerprint) {
  if (fingerprint) {
    resumeMap.delete(fingerprint);
  }
}

export async function uploadFileDirectToTelegram({
  file,
  effectiveName,
  folderId = null,
  thumbnail = null,
  duration = 0,
  fingerprint,
  partConcurrency = 2,
  waitIfPaused,
  isCancelled,
  onPhase,
  onProgress,
}) {
  const MAX_SIZE = 2 * 1024 * 1024 * 1024; // 2 GB
  const numSize = Number(file?.size || 0);
  if (numSize > MAX_SIZE) {
    throw new Error('File exceeds the 2.0 GB single-file limit');
  }
  if (numSize <= 0) {
    throw new Error('Cannot upload an empty 0-byte file to Telegram');
  }

  onPhase?.('Connecting directly to Telegram...');
  const cfg = await fetchClientConfig();
  let client = await getBrowserTelegramClient();
  if (!client) {
    throw new Error('Connect your Telegram account in Account Settings -> Telegram Integration to upload files.');
  }

  const { Api, readBigIntFromBuffer, generateRandomBytes, sleep, FloodWaitError, Buffer } =
    await loadGramJs();

  const safeName = sanitizeFileName(effectiveName || file.name);
  const resolvedMime = file.type || 'application/octet-stream';
  const totalParts = Math.max(1, Math.ceil(numSize / TG_PART_SIZE));
  const isLarge = numSize > LARGE_FILE_THRESHOLD;

  let state = fingerprint ? resumeMap.get(fingerprint) : null;
  if (!state || state.totalParts !== totalParts || Date.now() - state.createdAt > 12 * 3600 * 1000) {
    state = {
      fileId: readBigIntFromBuffer(generateRandomBytes(8), true, true),
      totalParts,
      isLarge,
      uploadedParts: new Set(),
      createdAt: Date.now(),
    };
    if (fingerprint) resumeMap.set(fingerprint, state);
  }

  const clientRef = { client };

  const sendPartWithRetry = async (filePart) => {
    const start = filePart * TG_PART_SIZE;
    const end = Math.min(numSize, start + TG_PART_SIZE);
    const arrayBuf = await file.slice(start, end).arrayBuffer();
    const bytes = Buffer.from(arrayBuf);

    const reqObj = state.isLarge
      ? new Api.upload.SaveBigFilePart({
          fileId: state.fileId,
          filePart,
          fileTotalParts: state.totalParts,
          bytes,
        })
      : new Api.upload.SaveFilePart({
          fileId: state.fileId,
          filePart,
          bytes,
        });

    let attempt = 0;
    let inlineFloodCount = 0;
    while (true) {
      if (isCancelled?.()) throw new Error('Cancelled');
      try {
        await withTimeout(
          (async () => {
            const sender = await clientRef.client.getSender(clientRef.client.session.dcId);
            return sender.send(reqObj);
          })(),
          MTPROTO_PART_TIMEOUT_MS,
          'Telegram part upload timed out'
        );
        return end - start;
      } catch (err) {
        if (isCancelled?.()) throw new Error('Cancelled');
        const floodSec = extractFloodWaitSeconds(err, FloodWaitError);
        if (floodSec !== null) {
          if (floodSec > MAX_INLINE_FLOOD_WAIT_SEC || inlineFloodCount >= 2) {
            const fwErr = new Error(
              `Telegram rate limit reached. Please wait ${floodSec}s before uploading again.`
            );
            fwErr.status = 429;
            fwErr.code = 'FLOOD_WAIT';
            fwErr.retryAfter = floodSec;
            throw fwErr;
          }
          inlineFloodCount += 1;
          onPhase?.(`Telegram rate limit — waiting ${floodSec + 1}s...`);
          await sleep((floodSec + 1) * 1000);
          continue;
        }

        attempt += 1;
        if (attempt < 4) {
          const fresh = await resetBrowserTelegramClient().catch(() => null);
          if (!fresh) {
            throw new Error('Telegram connection lost. Reconnect in Account Settings.');
          }
          clientRef.client = fresh;
          onPhase?.(`Reconnecting to Telegram (retry ${attempt}/3)...`);
          await sleep(1000 * attempt);
          continue;
        }
        throw err;
      }
    }
  };

  let uploadedBytes = 0;
  for (const pIdx of state.uploadedParts) {
    const s = pIdx * TG_PART_SIZE;
    const e = Math.min(numSize, s + TG_PART_SIZE);
    uploadedBytes += Math.max(0, e - s);
  }
  const baseResumedBytes = uploadedBytes;
  const startTime = Date.now();

  onPhase?.(
    state.uploadedParts.size > 0
      ? `Resumed from ${Math.min(99, Math.round((uploadedBytes / numSize) * 100))}%`
      : 'Uploading directly to Telegram'
  );

  let nextPartIdx = 0;
  const worker = async () => {
    while (true) {
      if (waitIfPaused) await waitIfPaused();
      if (isCancelled?.()) throw new Error('Cancelled');

      const partIdx = nextPartIdx;
      nextPartIdx += 1;
      if (partIdx >= totalParts) return;
      if (state.uploadedParts.has(partIdx)) continue;

      const partBytes = await sendPartWithRetry(partIdx);
      state.uploadedParts.add(partIdx);
      uploadedBytes = Math.min(numSize, uploadedBytes + partBytes);

      const newlyUploaded = Math.max(0, uploadedBytes - baseResumedBytes);
      const elapsedSec = Math.max(0.25, (Date.now() - startTime) / 1000);
      const speedBps = newlyUploaded / elapsedSec;
      const pct = Math.min(99, Math.round((uploadedBytes / numSize) * 100));
      const etaSec = speedBps > 0 ? Math.round(Math.max(0, numSize - uploadedBytes) / speedBps) : 0;
      onProgress?.(uploadedBytes, speedBps, etaSec, pct);
    }
  };

  const workersCount = Math.max(1, Math.min(Number(partConcurrency) || 2, totalParts));
  await Promise.all(Array.from({ length: workersCount }, () => worker()));

  if (isCancelled?.()) {
    if (fingerprint) resumeMap.delete(fingerprint);
    throw new Error('Cancelled');
  }

  onPhase?.('Finalizing Cloud Message...');
  onProgress?.(numSize, 0, 0, 100);

  let targetChatId = cfg.storageChatId || 'me';
  let targetEntity = 'me';
  if (targetChatId && targetChatId !== 'me') {
    try {
      targetEntity = await withTimeout(
        resolveEntityWithFallback(clientRef.client, targetChatId),
        MTPROTO_ENTITY_TIMEOUT_MS,
        'Telegram channel lookup timed out'
      );
    } catch {
      targetEntity = 'me';
      targetChatId = 'me';
    }
  }

  const fileHandle = state.isLarge
    ? new Api.InputFileBig({
        id: state.fileId,
        parts: state.totalParts,
        name: safeName,
      })
    : new Api.InputFile({
        id: state.fileId,
        parts: state.totalParts,
        name: safeName,
        md5Checksum: '',
      });

  let sentMsg = null;
  let sendAttempt = 0;
  let inlineFloodCount = 0;
  while (true) {
    if (isCancelled?.()) throw new Error('Cancelled');
    try {
      sentMsg = await withTimeout(
        clientRef.client.sendFile(targetEntity, {
          file: fileHandle,
          forceDocument: true,
          mimeType: resolvedMime,
          attributes: [new Api.DocumentAttributeFilename({ fileName: safeName })],
          caption: safeName,
        }),
        MTPROTO_SEND_FILE_TIMEOUT_MS,
        'Telegram finalize timed out'
      );
      break;
    } catch (sendErr) {
      const floodSec = extractFloodWaitSeconds(sendErr, FloodWaitError);
      if (floodSec !== null) {
        if (floodSec > MAX_INLINE_FLOOD_WAIT_SEC || inlineFloodCount >= 2) {
          throw new Error(`Telegram rate limit reached. Please wait ${floodSec}s and retry.`);
        }
        inlineFloodCount += 1;
        await sleep((floodSec + 1) * 1000);
        continue;
      }
      sendAttempt += 1;
      if (sendAttempt < 2) {
        const fresh = await resetBrowserTelegramClient().catch(() => null);
        if (!fresh) throw new Error('Telegram account disconnected before completion');
        clientRef.client = fresh;
        if (targetChatId !== 'me') {
          try {
            targetEntity = await withTimeout(
              resolveEntityWithFallback(clientRef.client, targetChatId),
              MTPROTO_ENTITY_TIMEOUT_MS,
              'Telegram channel lookup timed out'
            );
          } catch {
            targetEntity = 'me';
            targetChatId = 'me';
          }
        }
        await sleep(1500 * sendAttempt);
        continue;
      }
      throw sendErr;
    }
  }

  const actualSize = Number(sentMsg.media?.document?.size?.toString?.() || numSize);
  const regRes = await apiFetch('/files/register', {
    method: 'POST',
    body: {
      folderId: folderId || null,
      name: safeName,
      mimeType: resolvedMime,
      size: actualSize,
      duration: Math.max(0, Math.round(Number(duration) || 0)),
      thumbnail: thumbnail || null,
      tgChatId: targetChatId,
      tgMessageId: Number(sentMsg.id),
      storageType: 'telegram',
      isImported: false,
    },
  });

  if (fingerprint) resumeMap.delete(fingerprint);
  return { status: 'done', file: regRes.file };
}

import { apiFetch } from '../api/client';
import {
  getBrowserTelegramClient,
  loadGramJs,
  resolveEntityWithFallback,
} from './browserClient';
import {
  nativeBeginDirectDownload,
  nativeAppendDirectDownloadChunk,
  nativeFinishDirectDownload,
  nativeStartNotice,
  nativeUpdateNotice,
  nativeFinishNotice,
} from '../utils/nativeBridge';

const DEFAULT_CHUNK_MB = 12;
const PART_SIZE = 512 * 1024; // 512 KB aligned MTProto part size
const PREFETCH_CONCURRENCY = 4;
const STREAM_META_TTL_MS = 5 * 60 * 1000;
const MAX_PHOTO_CACHE_BYTES = 30 * 1024 * 1024;
const MAX_SINGLE_PHOTO_BYTES = 3 * 1024 * 1024;

const fileMetaMap = new Map(); // fileId -> file record
const streamMetaCache = new Map(); // fileId -> { msg, cachedAt }
const photoCache = new Map(); // fileId -> { bytes: Uint8Array, contentType }
let photoCacheBytes = 0;

export function registerFilesForStreaming(files) {
  if (!Array.isArray(files)) return;
  for (const f of files) {
    if (f && f.id) {
      fileMetaMap.set(String(f.id), f);
    }
  }
}

export async function getRegisteredFile(fileId) {
  const key = String(fileId);
  const cached = fileMetaMap.get(key);
  if (cached) return cached;
  const res = await apiFetch(`/files/${encodeURIComponent(key)}/info`);
  if (res?.file) {
    fileMetaMap.set(key, res.file);
    return res.file;
  }
  return null;
}

export function clearBrowserStreamCaches() {
  fileMetaMap.clear();
  streamMetaCache.clear();
  photoCache.clear();
  photoCacheBytes = 0;
}

function getCachedPhoto(fileId) {
  const key = String(fileId);
  const entry = photoCache.get(key);
  if (!entry) return null;
  photoCache.delete(key);
  photoCache.set(key, entry);
  return entry;
}

function setCachedPhoto(fileId, bytes, contentType) {
  if (!fileId || !bytes || bytes.length === 0 || bytes.length > MAX_SINGLE_PHOTO_BYTES) return;
  const key = String(fileId);
  const prev = photoCache.get(key);
  if (prev) {
    photoCacheBytes -= prev.bytes.length;
    photoCache.delete(key);
  }
  while (photoCacheBytes + bytes.length > MAX_PHOTO_CACHE_BYTES && photoCache.size > 0) {
    const oldestKey = photoCache.keys().next().value;
    const oldest = photoCache.get(oldestKey);
    photoCache.delete(oldestKey);
    if (oldest) photoCacheBytes -= oldest.bytes.length;
  }
  photoCache.set(key, { bytes, contentType });
  photoCacheBytes += bytes.length;
}

function resolveStreamWindowBytes(chunkMb) {
  const raw = Number(chunkMb);
  const mb =
    Number.isFinite(raw) && raw > 0
      ? Math.min(32, Math.max(1, Math.round(raw)))
      : DEFAULT_CHUNK_MB;
  return mb * 1024 * 1024;
}

function parseRangeHeader(rangeHeader, totalSize) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) return null;
  const [rawStart, rawEnd] = rangeHeader.replace('bytes=', '').split('-');
  let start = rawStart ? parseInt(rawStart, 10) : 0;
  let end = rawEnd ? parseInt(rawEnd, 10) : totalSize - 1;

  if (Number.isNaN(start) || start < 0) start = 0;
  if (Number.isNaN(end) || end >= totalSize) end = totalSize - 1;
  if (start > end || start >= totalSize) return { invalid: true };
  return { start, end, hasExplicitEnd: Boolean(rawEnd) };
}

function buildContentDisposition(fileName, download) {
  const mode = download ? 'attachment' : 'inline';
  const raw = String(fileName || 'file').replace(/[\r\n]/g, ' ').trim() || 'file';
  const hasNonAscii = /[^\x20-\x7E]/.test(raw);
  const asciiFallback = raw.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  if (!hasNonAscii) {
    return `${mode}; filename="${asciiFallback}"`;
  }
  const encoded = encodeURIComponent(raw);
  return `${mode}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function isFileRefError(err) {
  const msg = String(err?.errorMessage || err?.message || '');
  return msg.includes('FILE_REFERENCE_EXPIRED') || msg.includes('FILEREF_UPGRADE_NEEDED');
}

function buildDocLocation(Api, doc) {
  return new Api.InputDocumentFileLocation({
    id: doc.id,
    accessHash: doc.accessHash,
    fileReference: doc.fileReference,
    thumbSize: '',
  });
}

async function getTelegramMessageCached(client, file, forceRefresh = false) {
  const cacheKey = String(file.id || `${file.tg_chat_id}:${file.tg_message_id}`);
  if (!forceRefresh) {
    const cached = streamMetaCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < STREAM_META_TTL_MS) {
      return { msg: cached.msg, fromCache: true };
    }
  } else {
    streamMetaCache.delete(cacheKey);
  }

  const entity = await resolveEntityWithFallback(client, file.tg_chat_id, file.tg_channel_username);
  const messages = await client.getMessages(entity, { ids: [Number(file.tg_message_id)] });
  const msg = messages?.[0] || null;
  if (msg && msg.media) {
    streamMetaCache.set(cacheKey, { msg, cachedAt: Date.now() });
  }
  return { msg, fromCache: false };
}

async function fetchMtprotoPart(client, gram, docState, offsetBytes, timedOutBefore = false) {
  const { Api, bigInt, FileMigrateError } = gram;
  const sender = await client.getSender(docState.dcId);
  const request = new Api.upload.GetFile({
    location: docState.location,
    offset: bigInt(offsetBytes),
    limit: PART_SIZE,
  });

  try {
    const result = await client.invokeWithSender(request, sender);
    if (result instanceof Api.upload.FileCdnRedirect) {
      const err = new Error('CDN redirect encountered');
      err.isCdnRedirect = true;
      throw err;
    }
    const raw = result.bytes;
    if (raw instanceof Uint8Array) return raw;
    return new Uint8Array(raw || []);
  } catch (err) {
    if (err?.errorMessage === 'TIMEOUT' && !timedOutBefore) {
      await new Promise((r) => setTimeout(r, 800));
      return fetchMtprotoPart(client, gram, docState, offsetBytes, true);
    }
    if ((FileMigrateError && err instanceof FileMigrateError) || err?.newDc) {
      docState.dcId = err.newDc;
      return fetchMtprotoPart(client, gram, docState, offsetBytes, timedOutBefore);
    }
    throw err;
  }
}

function sendBytesOverPort(port, bytes, { status, headers }) {
  const copy = new Uint8Array(bytes);
  port.postMessage({ type: 'headers', status, headers });
  port.postMessage({ type: 'chunk', buffer: copy.buffer }, [copy.buffer]);
  port.postMessage({ type: 'end' });
}

function serveUint8ArrayWithRange(port, bytes, rangeHeader, { contentType, disposition, cacheControl }) {
  const range = parseRangeHeader(rangeHeader, bytes.length);
  if (range?.invalid) {
    port.postMessage({
      type: 'error',
      status: 416,
      message: 'Range Not Satisfiable',
      headers: { 'Content-Range': `bytes */${bytes.length}` },
    });
    return;
  }
  if (range) {
    const slice = bytes.subarray(range.start, range.end + 1);
    sendBytesOverPort(port, slice, {
      status: 206,
      headers: {
        'Content-Range': `bytes ${range.start}-${range.end}/${bytes.length}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(slice.length),
        'Content-Type': contentType,
        'Content-Disposition': disposition,
        'Cache-Control': cacheControl,
      },
    });
    return;
  }
  sendBytesOverPort(port, bytes, {
    status: 200,
    headers: {
      'Accept-Ranges': 'bytes',
      'Content-Length': String(bytes.length),
      'Content-Type': contentType,
      'Content-Disposition': disposition,
      'Cache-Control': cacheControl,
    },
  });
}

export async function streamTelegramToPort({ fileId, download = false, rangeHeader = '', chunkMb = null, port }) {
  let aborted = false;
  let iter = null;
  port.onmessage = (ev) => {
    if (ev?.data?.type === 'cancel') {
      aborted = true;
      iter?.return?.().catch(() => {});
    }
  };

  try {
    const file = await getRegisteredFile(fileId);
    if (!file || file.is_trashed) {
      port.postMessage({ type: 'error', status: 404, message: 'File not found' });
      return;
    }

    if (file.storage_type === 'local') {
      const fallbackUrl = download
        ? `/api/download/${file.id}/${encodeURIComponent(file.name)}`
        : `/api/stream/${file.id}`;
      port.postMessage({ type: 'fallback', url: fallbackUrl });
      return;
    }

    const mimeType = file.mime_type || 'application/octet-stream';
    const disposition = buildContentDisposition(file.name, download);
    const isImage = mimeType.startsWith('image/');
    const cacheControl = isImage && !download ? 'private, max-age=86400' : 'private, max-age=3600';

    if (isImage && !download) {
      const cachedPhoto = getCachedPhoto(file.id);
      if (cachedPhoto) {
        serveUint8ArrayWithRange(port, cachedPhoto.bytes, rangeHeader, {
          contentType: cachedPhoto.contentType,
          disposition,
          cacheControl,
        });
        return;
      }
    }

    const client = await getBrowserTelegramClient();
    if (!client) {
      port.postMessage({
        type: 'error',
        status: 503,
        message: 'Telegram Cloud Node is disconnected. Connect Telegram in Account Settings.',
      });
      return;
    }

    const gram = await loadGramJs();
    const { Api, bigInt } = gram;

    let msg;
    let metaFromCache = false;
    try {
      const fetched = await getTelegramMessageCached(client, file, false);
      msg = fetched.msg;
      metaFromCache = fetched.fromCache;
    } catch {
      port.postMessage({ type: 'error', status: 502, message: 'Unable to fetch media from Telegram' });
      return;
    }

    if (!msg || !msg.media) {
      streamMetaCache.delete(String(file.id || `${file.tg_chat_id}:${file.tg_message_id}`));
      port.postMessage({ type: 'error', status: 404, message: 'Media message no longer exists on Telegram' });
      return;
    }

    // Case A: Compressed Telegram Photo
    if (msg.media instanceof Api.MessageMediaPhoto || (msg.media.photo && !msg.media.document)) {
      const buf = await client.downloadMedia(msg);
      const photoBytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf || []);
      if (photoBytes.length === 0) {
        port.postMessage({ type: 'error', status: 404, message: 'Photo bytes unavailable on Telegram' });
        return;
      }
      const photoType = mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
      setCachedPhoto(file.id, photoBytes, photoType);
      serveUint8ArrayWithRange(port, photoBytes, rangeHeader, {
        contentType: photoType,
        disposition,
        cacheControl: download ? 'private, max-age=3600' : 'private, max-age=86400',
      });
      return;
    }

    // Case B: Telegram Document
    let doc = msg.media.document;
    if (!doc) {
      port.postMessage({ type: 'error', status: 404, message: 'Unsupported Telegram media type' });
      return;
    }

    const streamWindowBytes = resolveStreamWindowBytes(chunkMb);
    const actualTotalSize = Number(doc.size?.toString?.() || doc.size || file.size || 0);
    const range = parseRangeHeader(rangeHeader, actualTotalSize);
    if (range?.invalid) {
      port.postMessage({
        type: 'error',
        status: 416,
        message: 'Range Not Satisfiable',
      });
      return;
    }

    let start = 0;
    let end = actualTotalSize - 1;
    let statusCode = 200;

    if (range) {
      start = range.start;
      if (download) {
        end = range.hasExplicitEnd
          ? Math.min(range.end, actualTotalSize - 1)
          : actualTotalSize - 1;
      } else {
        end = range.hasExplicitEnd
          ? Math.min(range.end, actualTotalSize - 1)
          : Math.min(start + streamWindowBytes - 1, actualTotalSize - 1);
      }
      statusCode = 206;
    }

    const contentLength = Math.max(0, end - start + 1);
    if (contentLength === 0) {
      port.postMessage({
        type: 'headers',
        status: statusCode,
        headers: {
          'Accept-Ranges': 'bytes',
          'Content-Length': '0',
          'Content-Type': mimeType,
          'Content-Disposition': disposition,
        },
      });
      port.postMessage({ type: 'end' });
      return;
    }

    const docState = {
      dcId: doc.dcId,
      location: buildDocLocation(Api, doc),
    };

    const alignedOffset = Math.floor(start / PART_SIZE) * PART_SIZE;
    let skipBytes = start - alignedOffset;
    const totalNeeded = contentLength + skipBytes;
    const chunkCount = Math.max(1, Math.ceil(totalNeeded / PART_SIZE));

    let firstChunk = null;
    let useLegacyIter = false;

    try {
      firstChunk = await fetchMtprotoPart(client, gram, docState, alignedOffset);
    } catch (firstErr) {
      if (metaFromCache && isFileRefError(firstErr)) {
        const refreshed = await getTelegramMessageCached(client, file, true);
        if (refreshed.msg?.media?.document) {
          doc = refreshed.msg.media.document;
          docState.dcId = doc.dcId;
          docState.location = buildDocLocation(Api, doc);
          firstChunk = await fetchMtprotoPart(client, gram, docState, alignedOffset);
        } else {
          throw firstErr;
        }
      } else if (firstErr?.isCdnRedirect) {
        useLegacyIter = true;
      } else {
        throw firstErr;
      }
    }

    if (useLegacyIter) {
      iter = client.iterDownload({
        file: docState.location,
        dcId: docState.dcId,
        offset: bigInt(alignedOffset),
        requestSize: PART_SIZE,
        chunkSize: PART_SIZE,
        limit: chunkCount,
        fileSize: bigInt(actualTotalSize),
      })[Symbol.asyncIterator]();
      const first = await iter.next();
      if (first.done || !first.value) {
        port.postMessage({ type: 'error', status: 404, message: 'Empty stream returned from Telegram' });
        return;
      }
      firstChunk = first.value instanceof Uint8Array ? first.value : new Uint8Array(first.value);
    }

    if (!firstChunk || firstChunk.length === 0) {
      port.postMessage({ type: 'error', status: 404, message: 'Empty stream returned from Telegram' });
      return;
    }

    const headers = {
      'Accept-Ranges': 'bytes',
      'Content-Length': String(contentLength),
      'Content-Type': mimeType,
      'Content-Disposition': disposition,
      'Cache-Control': cacheControl,
    };
    if (statusCode === 206) {
      headers['Content-Range'] = `bytes ${start}-${end}/${actualTotalSize}`;
    }

    port.postMessage({ type: 'headers', status: statusCode, headers });

    let remaining = contentLength;
    const shouldCacheDocImage =
      isImage && !download && statusCode === 200 && actualTotalSize > 0 && actualTotalSize <= MAX_SINGLE_PHOTO_BYTES;
    const imageParts = shouldCacheDocImage ? [] : null;

    const emitSlice = (rawChunk) => {
      let view = rawChunk instanceof Uint8Array ? rawChunk : new Uint8Array(rawChunk);
      if (skipBytes > 0) {
        if (view.length <= skipBytes) {
          skipBytes -= view.length;
          return;
        }
        view = view.subarray(skipBytes);
        skipBytes = 0;
      }
      if (view.length > remaining) {
        view = view.subarray(0, remaining);
      }
      if (view.length === 0) return;

      const copy = new Uint8Array(view);
      if (imageParts) {
        imageParts.push(new Uint8Array(copy));
      }
      remaining -= copy.length;
      port.postMessage({ type: 'chunk', buffer: copy.buffer }, [copy.buffer]);
    };

    if (useLegacyIter) {
      emitSlice(firstChunk);
      while (!aborted && remaining > 0) {
        const next = await iter.next();
        if (next.done || !next.value) break;
        emitSlice(next.value);
      }
    } else {
      const prefetchMap = new Map();
      const scheduleAhead = (startIdx) => {
        for (let offsetIdx = 0; offsetIdx < PREFETCH_CONCURRENCY; offsetIdx += 1) {
          const targetIdx = startIdx + offsetIdx;
          if (targetIdx >= chunkCount || prefetchMap.has(targetIdx) || aborted) continue;
          const partOffset = alignedOffset + targetIdx * PART_SIZE;
          const partPromise = fetchMtprotoPart(client, gram, docState, partOffset);
          partPromise.catch(() => {});
          prefetchMap.set(targetIdx, partPromise);
        }
      };

      scheduleAhead(1);
      emitSlice(firstChunk);

      for (let idx = 1; idx < chunkCount && !aborted && remaining > 0; idx += 1) {
        scheduleAhead(idx + 1);
        const promise = prefetchMap.get(idx);
        prefetchMap.delete(idx);
        const chunkBytes = await promise;
        if (!chunkBytes || chunkBytes.length === 0) break;
        emitSlice(chunkBytes);
      }
    }

    if (imageParts && !aborted && remaining === 0) {
      const totalLen = imageParts.reduce((a, b) => a + b.length, 0);
      const merged = new Uint8Array(totalLen);
      let pos = 0;
      for (const p of imageParts) {
        merged.set(p, pos);
        pos += p.length;
      }
      setCachedPhoto(file.id, merged, mimeType);
    }

    if (!aborted) {
      port.postMessage({ type: 'end' });
    }
  } catch (err) {
    console.error('[BrowserStream] Error:', err);
    if (!aborted) {
      port.postMessage({
        type: 'error',
        status: 502,
        message: err?.message || 'Failed to stream from Telegram',
      });
    }
  }
}

export async function downloadTelegramFileFallback(file, onProgress = null) {
  if (!file) return;
  if (file.storage_type === 'local') {
    const a = document.createElement('a');
    a.href = `/api/download/${file.id}/${encodeURIComponent(file.name)}`;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }

  const client = await getBrowserTelegramClient();
  if (!client) {
    throw new Error('Telegram account is not connected. Connect Telegram in Account Settings.');
  }

  const { msg } = await getTelegramMessageCached(client, file, false);
  if (!msg || !msg.media) {
    throw new Error('Media message no longer exists on Telegram');
  }

  const buf = await client.downloadMedia(msg, {
    progressCallback: (received, total) => {
      if (onProgress && total) {
        onProgress(Number(received), Number(total));
      }
    },
  });
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf || []);
  const blob = new Blob([bytes], { type: file.mime_type || 'application/octet-stream' });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
}

function uint8ToBase64(bytes) {
  const CHUNK = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const sub = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    parts.push(String.fromCharCode.apply(null, sub));
  }
  return btoa(parts.join(''));
}

export async function downloadTelegramFileToNative(file, onProgress = null) {
  if (!file) return;
  const client = await getBrowserTelegramClient();
  if (!client) {
    throw new Error('Telegram account is not connected. Connect Telegram in Account Settings.');
  }

  const gram = await loadGramJs();
  const { Api, bigInt } = gram;
  const { msg, fromCache } = await getTelegramMessageCached(client, file, false);
  if (!msg || !msg.media) {
    throw new Error('Media message no longer exists on Telegram');
  }

  const { downloadId } = await nativeBeginDirectDownload({
    fileName: file.name,
    mimeType: file.mime_type || 'application/octet-stream',
  });
  const noticeId = `dl_${file.id}`;
  await nativeStartNotice({
    jobId: noticeId,
    title: `Downloading ${file.name}`,
    text: 'Connecting to Telegram...',
    progress: 0,
  });

  let success = false;
  try {
    if (msg.media instanceof Api.MessageMediaPhoto || (msg.media.photo && !msg.media.document)) {
      const buf = await client.downloadMedia(msg);
      const photoBytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf || []);
      for (let offset = 0; offset < photoBytes.length; offset += PART_SIZE) {
        const slice = photoBytes.subarray(offset, Math.min(offset + PART_SIZE, photoBytes.length));
        await nativeAppendDirectDownloadChunk({
          downloadId,
          base64Data: uint8ToBase64(slice),
        });
      }
      success = true;
      await nativeFinishNotice({
        jobId: noticeId,
        title: 'Download Complete ✓',
        text: `Saved ${file.name} to Downloads/TeleDrive`,
      });
      return;
    }

    let doc = msg.media.document;
    if (!doc) {
      throw new Error('Unsupported Telegram media type');
    }

    const totalSize = Number(doc.size?.toString?.() || doc.size || file.size || 0);
    const docState = {
      dcId: doc.dcId,
      location: buildDocLocation(Api, doc),
    };

    let received = 0;
    let lastNoticeTs = 0;
    let useLegacyIter = false;
    let firstPart = null;

    if (totalSize > 0) {
      try {
        firstPart = await fetchMtprotoPart(client, gram, docState, 0);
      } catch (firstErr) {
        if (fromCache && isFileRefError(firstErr)) {
          const refreshed = await getTelegramMessageCached(client, file, true);
          if (refreshed.msg?.media?.document) {
            doc = refreshed.msg.media.document;
            docState.dcId = doc.dcId;
            docState.location = buildDocLocation(Api, doc);
            firstPart = await fetchMtprotoPart(client, gram, docState, 0);
          } else {
            throw firstErr;
          }
        } else if (firstErr?.isCdnRedirect) {
          useLegacyIter = true;
        } else {
          throw firstErr;
        }
      }
    }

    const writeAndNotify = async (chunkBytes) => {
      if (!chunkBytes || chunkBytes.length === 0) return;
      const view =
        received + chunkBytes.length > totalSize && totalSize > 0
          ? chunkBytes.subarray(0, totalSize - received)
          : chunkBytes;
      if (view.length === 0) return;

      await nativeAppendDirectDownloadChunk({
        downloadId,
        base64Data: uint8ToBase64(view),
      });
      received += view.length;
      if (onProgress && totalSize > 0) {
        onProgress(received, totalSize);
      }
      const nowTs = Date.now();
      if (totalSize > 0 && nowTs - lastNoticeTs > 600) {
        lastNoticeTs = nowTs;
        const pct = Math.min(99, Math.round((received / totalSize) * 100));
        await nativeUpdateNotice({
          jobId: noticeId,
          title: `Downloading ${file.name}`,
          text: `${pct}% • ${(received / (1024 * 1024)).toFixed(1)} / ${(totalSize / (1024 * 1024)).toFixed(1)} MB`,
          progress: pct,
          indeterminate: false,
          isPaused: false,
        });
      }
    };

    if (useLegacyIter) {
      for await (const chunk of client.iterDownload({
        file: docState.location,
        dcId: docState.dcId,
        offset: bigInt(0),
        requestSize: PART_SIZE,
        chunkSize: PART_SIZE,
        fileSize: bigInt(totalSize),
      })) {
        const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk || []);
        await writeAndNotify(bytes);
      }
    } else if (firstPart) {
      await writeAndNotify(firstPart);
      for (let offset = PART_SIZE; offset < totalSize; offset += PART_SIZE) {
        const partBytes = await fetchMtprotoPart(client, gram, docState, offset);
        if (!partBytes || partBytes.length === 0) break;
        await writeAndNotify(partBytes);
      }
    }

    success = true;
    await nativeFinishNotice({
      jobId: noticeId,
      title: 'Download Complete ✓',
      text: `Saved ${file.name} to Downloads/TeleDrive`,
    });
  } catch (err) {
    await nativeFinishNotice({
      jobId: noticeId,
      title: 'Download Failed',
      text: `${file.name}: ${err?.message || 'Error'}`,
    });
    throw err;
  } finally {
    await nativeFinishDirectDownload({ downloadId, success });
  }
}

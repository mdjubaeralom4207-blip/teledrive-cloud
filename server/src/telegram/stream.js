const fs = require('fs');
const path = require('path');
const bigInt = require('big-integer');
const { Api, errors } = require('telegram');
const { getClientForUser, resolveEntityWithFallback } = require('./manager');
const { ensureDemoFilesOnDisk } = require('../demoFiles');

const DEFAULT_CHUNK_MB = 12;
const PART_SIZE = 512 * 1024; // 512 KB aligned MTProto part size (divisible by 4096)
const PREFETCH_CONCURRENCY = 4; // 4 concurrent 512 KB part fetches per stream
const STREAM_META_TTL_MS = 5 * 60 * 1000;
const MAX_PHOTO_CACHE_BYTES = 20 * 1024 * 1024;
const MAX_SINGLE_PHOTO_BYTES = 2 * 1024 * 1024;

const streamMetaCache = new Map(); // fileId -> { msg, cachedAt }
const photoCache = new Map(); // fileId -> { buf, contentType }
let photoCacheBytes = 0;

function getCachedPhoto(fileId) {
  const key = String(fileId);
  const entry = photoCache.get(key);
  if (!entry) return null;
  photoCache.delete(key);
  photoCache.set(key, entry);
  return entry;
}

function setCachedPhoto(fileId, buf, contentType) {
  if (!fileId || !buf || buf.length === 0 || buf.length > MAX_SINGLE_PHOTO_BYTES) return;
  const key = String(fileId);
  const prev = photoCache.get(key);
  if (prev) {
    photoCacheBytes -= prev.buf.length;
    photoCache.delete(key);
  }
  while (photoCacheBytes + buf.length > MAX_PHOTO_CACHE_BYTES && photoCache.size > 0) {
    const oldestKey = photoCache.keys().next().value;
    const oldest = photoCache.get(oldestKey);
    photoCache.delete(oldestKey);
    if (oldest) photoCacheBytes -= oldest.buf.length;
  }
  photoCache.set(key, { buf, contentType });
  photoCacheBytes += buf.length;
}

function resolveStreamWindowBytes(req) {
  const raw = Number(req.query?.chunkMb);
  let mb = Number.isFinite(raw) && raw > 0 ? Math.min(32, Math.max(1, Math.round(raw))) : DEFAULT_CHUNK_MB;
  if (process.env.VERCEL) {
    mb = Math.min(mb, 3);
  }
  return mb * 1024 * 1024;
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

function isFileRefError(err) {
  const msg = String(err?.errorMessage || err?.message || '');
  return msg.includes('FILE_REFERENCE_EXPIRED') || msg.includes('FILEREF_UPGRADE_NEEDED');
}

function buildDocLocation(doc) {
  return new Api.InputDocumentFileLocation({
    id: doc.id,
    accessHash: doc.accessHash,
    fileReference: doc.fileReference,
    thumbSize: '',
  });
}

async function fetchMtprotoPart(client, docState, offsetBytes, timedOutBefore = false) {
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
    return Buffer.isBuffer(result.bytes) ? result.bytes : Buffer.from(result.bytes || []);
  } catch (err) {
    if (err?.errorMessage === 'TIMEOUT' && !timedOutBefore) {
      await new Promise((r) => setTimeout(r, 800));
      return fetchMtprotoPart(client, docState, offsetBytes, true);
    }
    if ((errors?.FileMigrateError && err instanceof errors.FileMigrateError) || err?.newDc) {
      docState.dcId = err.newDc;
      return fetchMtprotoPart(client, docState, offsetBytes, timedOutBefore);
    }
    throw err;
  }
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

function buildStreamSecurityHeaders(mimeType, fileName, download) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  const m = String(mimeType || '').toLowerCase();
  const n = String(fileName || '').toLowerCase();
  const isActiveContent =
    m.includes('html') ||
    m.includes('svg') ||
    m.includes('xml') ||
    m.includes('javascript') ||
    /\.(html?|svg|xhtml|xml|js|mjs)$/i.test(n);

  if (!download && isActiveContent) {
    headers['Content-Security-Policy'] =
      "sandbox; default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline';";
  }
  return headers;
}

function serveBufferWithRange(req, res, buf, { contentType, disposition, cacheControl, securityHeaders }) {
  const range = parseRangeHeader(req.headers.range, buf.length);
  if (range?.invalid) {
    return res.status(416).set('Content-Range', `bytes */${buf.length}`).end();
  }
  if (range) {
    const slice = buf.subarray(range.start, range.end + 1);
    res.writeHead(206, {
      'Content-Range': `bytes ${range.start}-${range.end}/${buf.length}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': slice.length,
      'Content-Type': contentType,
      'Content-Disposition': disposition,
      'Cache-Control': cacheControl,
      ...securityHeaders,
    });
    return res.end(slice);
  }
  res.writeHead(200, {
    'Accept-Ranges': 'bytes',
    'Content-Length': buf.length,
    'Content-Type': contentType,
    'Content-Disposition': disposition,
    'Cache-Control': cacheControl,
    ...securityHeaders,
  });
  return res.end(buf);
}

async function streamFileResponse(req, res, file, { download = false } = {}) {
  const mimeType = file.mime_type || 'application/octet-stream';
  const disposition = buildContentDisposition(file.name, download);
  const securityHeaders = buildStreamSecurityHeaders(mimeType, file.name, download);
  const isImage = mimeType.startsWith('image/');
  const cacheControlHeader = isImage && !download ? 'private, max-age=86400' : 'private, max-age=3600';

  if (isImage && !download) {
    const cachedPhoto = getCachedPhoto(file.id);
    if (cachedPhoto) {
      return serveBufferWithRange(req, res, cachedPhoto.buf, {
        contentType: cachedPhoto.contentType,
        disposition,
        cacheControl: cacheControlHeader,
        securityHeaders: buildStreamSecurityHeaders(cachedPhoto.contentType, file.name, download),
      });
    }
  }

  // Local file fallback
  if (file.storage_type === 'local') {
    let resolvedLocalPath = file.local_path;
    if (!resolvedLocalPath || !fs.existsSync(resolvedLocalPath)) {
      const base = resolvedLocalPath ? path.basename(resolvedLocalPath) : '';
      if (
        file.name === 'TeleDrive_Architecture_Preview.svg' ||
        file.name === 'Getting_Started_Guide.txt' ||
        base.startsWith('demo-architecture-') ||
        base.startsWith('demo-welcome-')
      ) {
        const regenerated = ensureDemoFilesOnDisk(file.user_id);
        resolvedLocalPath =
          file.name === 'TeleDrive_Architecture_Preview.svg' || base.startsWith('demo-architecture-')
            ? regenerated.sampleSvgPath
            : regenerated.sampleTxtPath;
      }
    }
    if (!resolvedLocalPath || !fs.existsSync(resolvedLocalPath)) {
      return res.status(404).json({ error: 'File data not found on server' });
    }
    const stat = fs.statSync(resolvedLocalPath);
    const size = stat.size;
    const range = parseRangeHeader(req.headers.range, size);

    if (range?.invalid) {
      return res.status(416).set('Content-Range', `bytes */${size}`).end();
    }

    if (range) {
      const { start, end } = range;
      const chunkLen = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkLen,
        'Content-Type': mimeType,
        'Content-Disposition': disposition,
        ...securityHeaders,
      });
      const stream = fs.createReadStream(resolvedLocalPath, { start, end });
      req.on('close', () => stream.destroy());
      stream.pipe(res);
      return;
    }

    res.writeHead(200, {
      'Content-Length': size,
      'Content-Type': mimeType,
      'Accept-Ranges': 'bytes',
      'Content-Disposition': disposition,
      ...securityHeaders,
    });
    const stream = fs.createReadStream(resolvedLocalPath);
    req.on('close', () => stream.destroy());
    stream.pipe(res);
    return;
  }

  // Telegram MTProto Streaming (storage_type === 'telegram' | 'telegram_import')
  const client = await getClientForUser(file.user_id);
  if (!client) {
    return res.status(503).json({
      error: 'Telegram Cloud Node is disconnected. Connect Telegram in Account Settings to stream this file.',
    });
  }

  let msg;
  let metaFromCache = false;
  try {
    const fetched = await getTelegramMessageCached(client, file, false);
    msg = fetched.msg;
    metaFromCache = fetched.fromCache;
  } catch (err) {
    console.error('[Stream] Failed to fetch Telegram message:', err.message);
    return res.status(502).json({ error: 'Unable to fetch media from Telegram' });
  }

  if (!msg || !msg.media) {
    streamMetaCache.delete(String(file.id || `${file.tg_chat_id}:${file.tg_message_id}`));
    return res.status(404).json({ error: 'Media message no longer exists on Telegram' });
  }

  // Case A: Compressed Telegram Photo (MessageMediaPhoto)
  if (msg.media instanceof Api.MessageMediaPhoto || (msg.media.photo && !msg.media.document)) {
    try {
      const buf = await client.downloadMedia(msg);
      const photoBuf = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
      if (photoBuf.length === 0) {
        return res.status(404).json({ error: 'Photo bytes unavailable on Telegram' });
      }
      const photoType = mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
      setCachedPhoto(file.id, photoBuf, photoType);
      return serveBufferWithRange(req, res, photoBuf, {
        contentType: photoType,
        disposition,
        cacheControl: download ? 'private, max-age=3600' : 'private, max-age=86400',
        securityHeaders: buildStreamSecurityHeaders(photoType, file.name, download),
      });
    } catch (err) {
      console.error('[Stream] Photo download failed:', err.message);
      return res.status(502).json({ error: 'Failed to load photo from Telegram' });
    }
  }

  // Case B: Telegram Document (Videos, Audio, PDFs, HTML, Archives, Uncompressed Images)
  let doc = msg.media.document;
  if (!doc) {
    return res.status(404).json({ error: 'Unsupported Telegram media type' });
  }

  const streamWindowBytes = resolveStreamWindowBytes(req);
  const actualTotalSize = Number(doc.size?.toString?.() || doc.size || file.size || 0);
  const range = parseRangeHeader(req.headers.range, actualTotalSize);
  if (range?.invalid) {
    return res.status(416).set('Content-Range', `bytes */${actualTotalSize}`).end();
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
    res.writeHead(statusCode, {
      'Accept-Ranges': 'bytes',
      'Content-Length': 0,
      'Content-Type': mimeType,
      'Content-Disposition': disposition,
    });
    return res.end();
  }

  const docState = {
    dcId: doc.dcId,
    location: buildDocLocation(doc),
  };

  const alignedOffset = Math.floor(start / PART_SIZE) * PART_SIZE;
  let skipBytes = start - alignedOffset;
  const totalNeeded = contentLength + skipBytes;
  const chunkCount = Math.max(1, Math.ceil(totalNeeded / PART_SIZE));

  // Fetch first part (+ start prefetching next part in parallel) BEFORE sending headers
  let firstChunk = null;
  let useLegacyIter = false;
  let iter = null;

  try {
    try {
      firstChunk = await fetchMtprotoPart(client, docState, alignedOffset);
    } catch (firstErr) {
      if (metaFromCache && isFileRefError(firstErr)) {
        const refreshed = await getTelegramMessageCached(client, file, true);
        if (refreshed.msg?.media?.document) {
          doc = refreshed.msg.media.document;
          docState.dcId = doc.dcId;
          docState.location = buildDocLocation(doc);
          firstChunk = await fetchMtprotoPart(client, docState, alignedOffset);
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
        return res.status(404).json({ error: 'Empty stream returned from Telegram' });
      }
      firstChunk = Buffer.isBuffer(first.value) ? first.value : Buffer.from(first.value);
    }

    if (!firstChunk || firstChunk.length === 0) {
      return res.status(404).json({ error: 'Empty stream returned from Telegram' });
    }
  } catch (err) {
    console.error('[Stream] Failed to start MTProto download:', err.message);
    return res.status(502).json({ error: err.message || 'Failed to stream from Telegram' });
  }

  const headers = {
    'Accept-Ranges': 'bytes',
    'Content-Length': contentLength,
    'Content-Type': mimeType,
    'Content-Disposition': disposition,
    'Cache-Control': cacheControlHeader,
    ...securityHeaders,
  };
  if (statusCode === 206) {
    headers['Content-Range'] = `bytes ${start}-${end}/${actualTotalSize}`;
  }

  res.writeHead(statusCode, headers);

  let remaining = contentLength;
  let aborted = false;
  const shouldCacheDocImage =
    isImage && !download && statusCode === 200 && actualTotalSize > 0 && actualTotalSize <= MAX_SINGLE_PHOTO_BYTES;
  const imageChunks = shouldCacheDocImage ? [] : null;

  req.on('close', () => {
    aborted = true;
    iter?.return?.().catch(() => {});
  });

  const writeBuffer = async (rawChunk) => {
    let buf = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    if (skipBytes > 0) {
      if (buf.length <= skipBytes) {
        skipBytes -= buf.length;
        return;
      }
      buf = buf.subarray(skipBytes);
      skipBytes = 0;
    }
    if (buf.length > remaining) {
      buf = buf.subarray(0, remaining);
    }
    if (buf.length === 0) return;

    if (imageChunks) {
      imageChunks.push(Buffer.from(buf));
    }

    const ok = res.write(buf);
    remaining -= buf.length;
    if (!ok && !aborted && remaining > 0) {
      await new Promise((resolve) => res.once('drain', resolve));
    }
  };

  try {
    if (useLegacyIter) {
      await writeBuffer(firstChunk);
      while (!aborted && !res.writableEnded && remaining > 0) {
        const next = await iter.next();
        if (next.done || !next.value) break;
        await writeBuffer(next.value);
      }
    } else {
      const prefetchMap = new Map();
      const scheduleAhead = (startIdx) => {
        for (let offsetIdx = 0; offsetIdx < PREFETCH_CONCURRENCY; offsetIdx += 1) {
          const targetIdx = startIdx + offsetIdx;
          if (targetIdx >= chunkCount || prefetchMap.has(targetIdx) || aborted) continue;
          const partOffset = alignedOffset + targetIdx * PART_SIZE;
          const partPromise = fetchMtprotoPart(client, docState, partOffset);
          // Prevent UnhandledPromiseRejection if stream aborts before this prefetched chunk is awaited
          partPromise.catch(() => {});
          prefetchMap.set(targetIdx, partPromise);
        }
      };

      // Begin prefetching parts 1..PREFETCH_CONCURRENCY while writing part 0
      scheduleAhead(1);
      await writeBuffer(firstChunk);

      for (let idx = 1; idx < chunkCount && !aborted && !res.writableEnded && remaining > 0; idx += 1) {
        scheduleAhead(idx + 1);
        const promise = prefetchMap.get(idx);
        prefetchMap.delete(idx);
        const chunkBuf = await promise;
        if (!chunkBuf || chunkBuf.length === 0) break;
        await writeBuffer(chunkBuf);
      }
    }

    if (imageChunks && !aborted && remaining === 0) {
      setCachedPhoto(file.id, Buffer.concat(imageChunks), mimeType);
    }
    if (!res.writableEnded) {
      res.end();
    }
  } catch (err) {
    console.error('[Stream] Error mid-stream:', err.message);
    if (imageChunks && !aborted && remaining === 0) {
      setCachedPhoto(file.id, Buffer.concat(imageChunks), mimeType);
    }
    if (!res.writableEnded) {
      res.end();
    }
  }
}

module.exports = { streamFileResponse };

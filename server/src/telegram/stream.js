const fs = require('fs');
const bigInt = require('big-integer');
const { Api } = require('telegram');
const { getClientForUser, resolveEntityWithFallback } = require('./manager');

const DEFAULT_CHUNK_WINDOW = 2 * 1024 * 1024; // 2 MB partial stream window per request
const PART_SIZE = 512 * 1024; // 512 KB aligned MTProto part size (divisible by 4096)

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
  const raw = String(fileName || 'file');
  const asciiFallback = raw.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(raw);
  return `${mode}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

async function streamFileResponse(req, res, file, { download = false } = {}) {
  const mimeType = file.mime_type || 'application/octet-stream';
  const disposition = buildContentDisposition(file.name, download);

  // Local file fallback
  if (file.storage_type === 'local') {
    if (!file.local_path || !fs.existsSync(file.local_path)) {
      return res.status(404).json({ error: 'File data not found on server' });
    }
    const stat = fs.statSync(file.local_path);
    const size = stat.size;
    const range = parseRangeHeader(req.headers.range, size);

    if (range?.invalid) {
      return res.status(416).set('Content-Range', `bytes */${size}`).end();
    }

    if (range && !download) {
      const { start, end } = range;
      const chunkLen = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkLen,
        'Content-Type': mimeType,
        'Content-Disposition': disposition,
      });
      const stream = fs.createReadStream(file.local_path, { start, end });
      req.on('close', () => stream.destroy());
      stream.pipe(res);
      return;
    }

    res.writeHead(200, {
      'Content-Length': size,
      'Content-Type': mimeType,
      'Accept-Ranges': 'bytes',
      'Content-Disposition': disposition,
    });
    const stream = fs.createReadStream(file.local_path);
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
  try {
    const entity = await resolveEntityWithFallback(client, file.tg_chat_id, file.tg_channel_username);
    const messages = await client.getMessages(entity, { ids: [Number(file.tg_message_id)] });
    msg = messages?.[0];
  } catch (err) {
    console.error('[Stream] Failed to fetch Telegram message:', err.message);
    return res.status(502).json({ error: 'Unable to fetch media from Telegram' });
  }

  if (!msg || !msg.media) {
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
      const range = parseRangeHeader(req.headers.range, photoBuf.length);
      if (range?.invalid) {
        return res.status(416).set('Content-Range', `bytes */${photoBuf.length}`).end();
      }
      if (range && !download) {
        const slice = photoBuf.subarray(range.start, range.end + 1);
        res.writeHead(206, {
          'Content-Range': `bytes ${range.start}-${range.end}/${photoBuf.length}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': slice.length,
          'Content-Type': mimeType.startsWith('image/') ? mimeType : 'image/jpeg',
          'Content-Disposition': disposition,
          'Cache-Control': 'private, max-age=3600',
        });
        return res.end(slice);
      }

      res.writeHead(200, {
        'Accept-Ranges': 'bytes',
        'Content-Length': photoBuf.length,
        'Content-Type': mimeType.startsWith('image/') ? mimeType : 'image/jpeg',
        'Content-Disposition': disposition,
        'Cache-Control': 'private, max-age=3600',
      });
      return res.end(photoBuf);
    } catch (err) {
      console.error('[Stream] Photo download failed:', err.message);
      return res.status(502).json({ error: 'Failed to load photo from Telegram' });
    }
  }

  // Case B: Telegram Document (Videos, Audio, PDFs, HTML, Archives, Uncompressed Images)
  const doc = msg.media.document;
  if (!doc) {
    return res.status(404).json({ error: 'Unsupported Telegram media type' });
  }

  const actualTotalSize = Number(doc.size?.toString?.() || doc.size || file.size || 0);
  const range = parseRangeHeader(req.headers.range, actualTotalSize);
  if (range?.invalid) {
    return res.status(416).set('Content-Range', `bytes */${actualTotalSize}`).end();
  }

  let start = 0;
  let end = actualTotalSize - 1;
  let statusCode = 200;

  if (range && !download) {
    start = range.start;
    end = range.hasExplicitEnd
      ? Math.min(range.end, actualTotalSize - 1)
      : Math.min(start + DEFAULT_CHUNK_WINDOW - 1, actualTotalSize - 1);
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

  const inputLocation = new Api.InputDocumentFileLocation({
    id: doc.id,
    accessHash: doc.accessHash,
    fileReference: doc.fileReference,
    thumbSize: '',
  });

  const alignedOffset = Math.floor(start / PART_SIZE) * PART_SIZE;
  let skipBytes = start - alignedOffset;
  const totalNeeded = contentLength + skipBytes;
  const chunkCount = Math.max(1, Math.ceil(totalNeeded / PART_SIZE));

  let iter;
  let firstChunk;
  try {
    // GramJS iterDownload takes ONE single options object!
    iter = client.iterDownload({
      file: inputLocation,
      dcId: doc.dcId,
      offset: bigInt(alignedOffset),
      requestSize: PART_SIZE,
      chunkSize: PART_SIZE,
      limit: chunkCount,
      fileSize: bigInt(actualTotalSize),
    })[Symbol.asyncIterator]();

    // Fetch first chunk BEFORE sending headers so errors return proper 502 instead of 0-byte stalled downloads
    const first = await iter.next();
    if (first.done || !first.value) {
      return res.status(404).json({ error: 'Empty stream returned from Telegram' });
    }
    firstChunk = first.value;
  } catch (err) {
    console.error('[Stream] Failed to start MTProto download:', err.message);
    return res.status(502).json({ error: err.message || 'Failed to stream from Telegram' });
  }

  const headers = {
    'Accept-Ranges': 'bytes',
    'Content-Length': contentLength,
    'Content-Type': mimeType,
    'Content-Disposition': disposition,
    'Cache-Control': 'private, max-age=3600',
  };
  if (statusCode === 206) {
    headers['Content-Range'] = `bytes ${start}-${end}/${actualTotalSize}`;
  }

  res.writeHead(statusCode, headers);

  let remaining = contentLength;
  let aborted = false;

  req.on('close', () => {
    aborted = true;
    iter.return?.().catch(() => {});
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

    const ok = res.write(buf);
    remaining -= buf.length;
    if (!ok && !aborted && remaining > 0) {
      await new Promise((resolve) => res.once('drain', resolve));
    }
  };

  try {
    await writeBuffer(firstChunk);

    while (!aborted && !res.writableEnded && remaining > 0) {
      const next = await iter.next();
      if (next.done || !next.value) break;
      await writeBuffer(next.value);
    }

    if (!res.writableEnded) {
      res.end();
    }
  } catch (err) {
    console.error('[Stream] Error mid-stream:', err.message);
    if (!res.writableEnded) {
      res.end();
    }
  }
}

module.exports = { streamFileResponse };

const fs = require('fs');
const bigInt = require('big-integer');
const { Api } = require('telegram');
const { getClientForUser } = require('./manager');

const DEFAULT_CHUNK_WINDOW = 2 * 1024 * 1024; // 2 MB partial stream window per request
const ALIGN_UNIT = 4096; // Telegram MTProto requires offset % 4096 === 0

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

async function resolveTelegramEntity(client, file) {
  if (file.tg_channel_username) {
    return client.getEntity(file.tg_channel_username);
  }
  if (file.tg_chat_id === 'me') {
    return 'me';
  }
  try {
    return await client.getEntity(file.tg_chat_id);
  } catch {
    // Numeric channel ID fallback
    const cleanId = String(file.tg_chat_id).replace(/^-100/, '').replace(/^-/, '');
    return new Api.PeerChannel({ channelId: bigInt(cleanId) });
  }
}

async function streamFileResponse(req, res, file, { download = false } = {}) {
  const totalSize = Number(file.size || 0);
  const mimeType = file.mime_type || 'application/octet-stream';
  const safeName = String(file.name || 'file').replace(/"/g, '');
  const disposition = download ? `attachment; filename="${safeName}"` : `inline; filename="${safeName}"`;

  // Demo virtual sample files (tiny synthetic MP4/PDF fallback if local_path doesn't exist)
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

  let entity;
  let messages;
  try {
    entity = await resolveTelegramEntity(client, file);
    messages = await client.getMessages(entity, { ids: [Number(file.tg_message_id)] });
  } catch (err) {
    console.error('[Stream] Failed to fetch Telegram message:', err.message);
    return res.status(502).json({ error: 'Unable to fetch media from Telegram' });
  }

  const msg = messages?.[0];
  if (!msg || !msg.media) {
    return res.status(404).json({ error: 'Media message no longer exists on Telegram' });
  }

  const range = parseRangeHeader(req.headers.range, totalSize);
  if (range?.invalid) {
    return res.status(416).set('Content-Range', `bytes */${totalSize}`).end();
  }

  let start = 0;
  let end = totalSize - 1;
  let statusCode = 200;

  if (range && !download) {
    start = range.start;
    // Cap open-ended video seek ranges to 2 MB so browser seeks respond instantly
    end = range.hasExplicitEnd
      ? Math.min(range.end, totalSize - 1)
      : Math.min(start + DEFAULT_CHUNK_WINDOW - 1, totalSize - 1);
    statusCode = 206;
  }

  const contentLength = Math.max(0, end - start + 1);
  const headers = {
    'Accept-Ranges': 'bytes',
    'Content-Length': contentLength,
    'Content-Type': mimeType,
    'Content-Disposition': disposition,
    'Cache-Control': 'private, max-age=3600',
  };
  if (statusCode === 206) {
    headers['Content-Range'] = `bytes ${start}-${end}/${totalSize}`;
  }

  res.writeHead(statusCode, headers);

  if (contentLength === 0) {
    return res.end();
  }

  const alignedOffset = Math.floor(start / ALIGN_UNIT) * ALIGN_UNIT;
  let skipBytes = start - alignedOffset;
  let remaining = contentLength;
  let aborted = false;

  req.on('close', () => {
    aborted = true;
  });

  try {
    const iterator = client.iterDownload(msg.media, {
      offset: bigInt(alignedOffset),
      limit: contentLength + skipBytes,
      requestSize: 512 * 1024,
    });

    for await (const chunk of iterator) {
      if (aborted || res.writableEnded) break;
      let buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);

      if (skipBytes > 0) {
        if (buf.length <= skipBytes) {
          skipBytes -= buf.length;
          continue;
        }
        buf = buf.subarray(skipBytes);
        skipBytes = 0;
      }

      if (buf.length > remaining) {
        buf = buf.subarray(0, remaining);
      }

      const ok = res.write(buf);
      remaining -= buf.length;

      if (remaining <= 0) break;
      if (!ok && !aborted) {
        await new Promise((resolve) => res.once('drain', resolve));
      }
    }

    if (!res.writableEnded) {
      res.end();
    }
  } catch (err) {
    console.error('[Stream] Error during MTProto download:', err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Stream interrupted' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

module.exports = { streamFileResponse };

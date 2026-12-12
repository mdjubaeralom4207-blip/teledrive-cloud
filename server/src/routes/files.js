const express = require('express');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const mime = require('mime-types');
const { getDb } = require('../db');
const { generateToken } = require('../crypto');
const { requireAuth } = require('../middleware/auth');
const {
  initUpload,
  appendChunk,
  completeUpload,
  getUploadStatus,
  cancelUpload,
} = require('../telegram/upload');
const { importTelegramLink, syncStorageChannel } = require('../telegram/importer');
const { collectFolderTreeIds, permanentlyDeleteFiles } = require('../telegram/delete');

const router = express.Router();
router.use(requireAuth);

function buildCategoryClause(category, alias = '') {
  const col = alias ? `${alias}.mime_type` : 'mime_type';
  switch (category) {
    case 'video':
      return `${col} LIKE 'video/%'`;
    case 'photo':
      return `${col} LIKE 'image/%'`;
    case 'pdf':
      return `(${col} = 'application/pdf' OR ${col} LIKE '%pdf%' OR ${col} LIKE 'text/%' OR ${col} LIKE '%document%')`;
    case 'audio':
      return `${col} LIKE 'audio/%'`;
    default:
      return '1=1';
  }
}

function buildOrderClause(sort, alias = '') {
  const p = alias ? `${alias}.` : '';
  switch (sort) {
    case 'date-asc':
      return `${p}created_at ASC`;
    case 'name-asc':
      return `${p}name ASC`;
    case 'name-desc':
      return `${p}name DESC`;
    case 'size-desc':
      return `${p}size DESC`;
    case 'size-asc':
      return `${p}size ASC`;
    case 'date-desc':
    default:
      return `${p}created_at DESC`;
  }
}

async function listFilesForUser(db, user, { section, folderId, category, search, sort }) {
  if (section === 'shared') {
    const catClause = buildCategoryClause(category, 'f');
    const orderClause = buildOrderClause(sort, 'f');
    const args = [user.email];
    let searchClause = '';
    if (search) {
      searchClause = 'AND LOWER(f.name) LIKE ?';
      args.push(`%${search}%`);
    }

    const result = await db.execute({
      sql: `SELECT f.*, fs.role AS shared_role, u.full_name AS owner_name, u.email AS owner_email
            FROM file_shares fs
            JOIN files f ON f.id = fs.file_id
            JOIN users u ON u.id = f.user_id
            WHERE LOWER(fs.shared_with_email) = LOWER(?)
              AND f.is_trashed = 0
              AND ${catClause}
              ${searchClause}
            ORDER BY ${orderClause}`,
      args,
    });
    return result.rows;
  }

  const conditions = ['user_id = ?'];
  const args = [user.id];

  if (section === 'trash') {
    conditions.push('is_trashed = 1');
  } else {
    conditions.push('is_trashed = 0');
    conditions.push('(folder_id IS NULL OR folder_id NOT IN (SELECT id FROM folders WHERE user_id = ? AND is_trashed = 1))');
    args.push(user.id);
  }

  if (section === 'imported') {
    conditions.push('is_imported = 1');
  } else if (section === 'starred') {
    conditions.push('is_starred = 1');
  } else if (section === 'drive' && !search) {
    if (folderId) {
      conditions.push('folder_id = ?');
      args.push(folderId);
    } else {
      conditions.push('folder_id IS NULL');
    }
  }

  conditions.push(buildCategoryClause(category));

  if (search) {
    conditions.push('LOWER(name) LIKE ?');
    args.push(`%${search}%`);
  }

  const orderClause = buildOrderClause(sort);
  const result = await db.execute({
    sql: `SELECT * FROM files WHERE ${conditions.join(' AND ')} ORDER BY ${orderClause}`,
    args,
  });
  return result.rows;
}

async function listFoldersForUser(db, userId, { section, folderId, search }) {
  if (section === 'trash') {
    const res = await db.execute({
      sql: 'SELECT * FROM folders WHERE user_id = ? AND is_trashed = 1 ORDER BY trashed_at DESC',
      args: [userId],
    });
    return res.rows;
  }
  if (section === 'starred') {
    const res = await db.execute({
      sql: 'SELECT * FROM folders WHERE user_id = ? AND is_trashed = 0 AND is_starred = 1 ORDER BY name ASC',
      args: [userId],
    });
    return res.rows;
  }
  if (section === 'shared' || section === 'imported') return [];
  if (search) {
    const res = await db.execute({
      sql: 'SELECT * FROM folders WHERE user_id = ? AND is_trashed = 0 AND LOWER(name) LIKE ? ORDER BY name ASC',
      args: [userId, `%${search}%`],
    });
    return res.rows;
  }
  const res = folderId
    ? await db.execute({
        sql: 'SELECT * FROM folders WHERE user_id = ? AND is_trashed = 0 AND parent_id = ? ORDER BY name ASC',
        args: [userId, folderId],
      })
    : await db.execute({
        sql: 'SELECT * FROM folders WHERE user_id = ? AND is_trashed = 0 AND parent_id IS NULL ORDER BY name ASC',
        args: [userId],
      });
  return res.rows;
}

async function buildBreadcrumbsForUser(db, userId, { section, folderId }) {
  if (section !== 'drive' || !folderId) return [];
  const crumbs = [];
  let cursorId = folderId;
  let guard = 0;
  while (cursorId && guard < 20) {
    guard += 1;
    const fRes = await db.execute({
      sql: 'SELECT id, name, parent_id FROM folders WHERE id = ? AND user_id = ?',
      args: [cursorId, userId],
    });
    const row = fRes.rows[0];
    if (!row) break;
    crumbs.unshift({ id: row.id, name: row.name });
    cursorId = row.parent_id;
  }
  return crumbs;
}

router.get('/', async (req, res) => {
  try {
    const db = getDb();
    const files = await listFilesForUser(db, req.user, {
      section: String(req.query.section || 'drive'),
      folderId: req.query.folderId ? String(req.query.folderId) : null,
      category: String(req.query.category || 'all'),
      search: String(req.query.search || '').trim().toLowerCase(),
      sort: String(req.query.sort || 'date-desc'),
    });
    res.json({ files });
  } catch (err) {
    console.error('[Files] List error:', err);
    res.status(500).json({ error: 'Failed to load files' });
  }
});

router.get('/workspace', async (req, res) => {
  try {
    const db = getDb();
    const section = String(req.query.section || 'drive');
    const folderId = req.query.folderId ? String(req.query.folderId) : null;
    const category = String(req.query.category || 'all');
    const search = String(req.query.search || '').trim().toLowerCase();
    const sort = String(req.query.sort || 'date-desc');

    const [folders, files, breadcrumbs, statsRes] = await Promise.all([
      listFoldersForUser(db, req.user.id, { section, folderId, search }),
      listFilesForUser(db, req.user, { section, folderId, category, search, sort }),
      buildBreadcrumbsForUser(db, req.user.id, { section, folderId }),
      db.execute({
        sql: 'SELECT COALESCE(SUM(size), 0) AS totalBytes FROM files WHERE user_id = ? AND is_trashed = 0',
        args: [req.user.id],
      }),
    ]);

    res.json({
      folders,
      files,
      breadcrumbs,
      totalBytes: Number(statsRes.rows[0]?.totalBytes || 0),
    });
  } catch (err) {
    console.error('[Files] Workspace load error:', err);
    res.status(500).json({ error: 'Failed to load workspace' });
  }
});

function attachResponseAbortController(res) {
  const ac = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      ac.abort();
    }
  });
  return ac;
}

function sendUploadError(res, err, fallbackMsg) {
  if (res.writableEnded || res.headersSent || err?.code === 'CLIENT_ABORTED') {
    return;
  }
  if (err?.retryAfter) {
    res.set('Retry-After', String(err.retryAfter));
  }
  res.status(err?.status || 400).json({
    error: err?.message || fallbackMsg,
    code: err?.code || undefined,
    retryAfter: err?.retryAfter || undefined,
  });
}

// Chunked Upload Endpoints
router.post('/upload/init', async (req, res) => {
  try {
    const { folderId, name, size, mimeType, totalChunks, chunkSize, fingerprint, thumbnail, duration } = req.body;
    if (!name) return res.status(400).json({ error: 'File name is required' });
    if (
      String(req.user?.email || '').toLowerCase() === 'demo@teledrive.cloud' &&
      Number(size || 0) > 5 * 1024 * 1024
    ) {
      return res.status(403).json({
        error: 'Demo uploads are limited to 5 MB. Create a free account for 2.0 GB uploads!',
      });
    }
    const result = await initUpload({
      userId: req.user.id,
      folderId: folderId || null,
      name,
      size: Number(size || 0),
      mimeType,
      totalChunks: Number(totalChunks || 1),
      chunkSize: Number(chunkSize || 0),
      fingerprint,
      thumbnail,
      duration,
    });
    res.json(result);
  } catch (err) {
    sendUploadError(res, err, 'Upload initialization failed');
  }
});

router.post(
  '/upload/:uploadId/chunk',
  express.raw({ type: 'application/octet-stream', limit: '12mb' }),
  async (req, res) => {
    const ac = attachResponseAbortController(res);
    try {
      const chunkIndex = req.query.index || req.headers['x-chunk-index'] || 0;
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
      const result = await appendChunk(req.params.uploadId, chunkIndex, buf, req.user.id, ac.signal);
      if (!res.writableEnded && !ac.signal.aborted) {
        res.json(result);
      }
    } catch (err) {
      sendUploadError(res, err, 'Chunk upload failed');
    }
  }
);

router.post('/upload/:uploadId/complete', async (req, res) => {
  const ac = attachResponseAbortController(res);
  try {
    const result = await completeUpload(req.params.uploadId, req.user.id, ac.signal);
    if (!res.writableEnded && !ac.signal.aborted) {
      res.json(result);
    }
  } catch (err) {
    sendUploadError(res, err, 'Failed to finalize upload');
  }
});

router.get('/upload/:uploadId/status', (req, res) => {
  const status = getUploadStatus(req.params.uploadId, req.user.id);
  if (!status) return res.status(404).json({ error: 'Upload job not found' });
  res.json(status);
});

router.delete('/upload/:uploadId', async (req, res) => {
  try {
    await cancelUpload(req.params.uploadId, req.user.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(err.status || 400).json({ error: err.message || 'Failed to cancel upload' });
  }
});

// Direct Browser-to-Telegram file registration endpoints (zero server bandwidth)
router.post('/register', async (req, res) => {
  try {
    if (String(req.user?.email || '').toLowerCase() === 'demo@teledrive.cloud') {
      return res.status(403).json({ error: 'Demo account cannot register Telegram uploads.' });
    }

    const body = req.body || {};
    const rawName = String(body.name || '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 180).trim();
    if (!rawName) return res.status(400).json({ error: 'File name is required' });

    const tgMessageId = Number(body.tgMessageId);
    if (!Number.isInteger(tgMessageId) || tgMessageId <= 0) {
      return res.status(400).json({ error: 'Valid Telegram message ID is required' });
    }

    const size = Math.max(0, Number(body.size) || 0);
    const folderId = body.folderId ? String(body.folderId) : null;
    const db = getDb();

    if (folderId) {
      const fCheck = await db.execute({
        sql: 'SELECT id FROM folders WHERE id = ? AND user_id = ?',
        args: [folderId, req.user.id],
      });
      if (!fCheck.rows[0]) {
        return res.status(404).json({ error: 'Target folder not found' });
      }
    }

    const resolvedMime = String(body.mimeType || '').trim() || mime.lookup(rawName) || 'application/octet-stream';
    const safeDuration = Math.max(0, Math.round(Number(body.duration) || 0));
    const safeThumb =
      typeof body.thumbnail === 'string' && body.thumbnail.startsWith('data:image/') && body.thumbnail.length <= 85000
        ? body.thumbnail
        : null;
    const tgChatId = String(body.tgChatId || 'me').trim() || 'me';
    const tgChannelUsername = body.tgChannelUsername ? String(body.tgChannelUsername).trim() : null;
    const storageType = body.storageType === 'telegram_import' ? 'telegram_import' : 'telegram';
    const isImported = body.isImported ? 1 : 0;
    const createdAt =
      body.createdAt && !Number.isNaN(Date.parse(body.createdAt))
        ? new Date(body.createdAt).toISOString()
        : new Date().toISOString();

    const fileId = uuidv4();
    const shareToken = generateToken(12);

    await db.execute({
      sql: `INSERT INTO files (
        id, user_id, folder_id, name, mime_type, size, duration, thumbnail, storage_type,
        tg_chat_id, tg_message_id, tg_channel_username, is_imported, is_starred, is_trashed,
        share_token, share_access, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, 'restricted', ?)`,
      args: [
        fileId,
        req.user.id,
        folderId,
        rawName,
        resolvedMime,
        size,
        safeDuration,
        safeThumb,
        storageType,
        tgChatId,
        tgMessageId,
        tgChannelUsername,
        isImported,
        shareToken,
        createdAt,
      ],
    });

    const rowRes = await db.execute({ sql: 'SELECT * FROM files WHERE id = ?', args: [fileId] });
    res.status(201).json({ ok: true, file: rowRes.rows[0] });
  } catch (err) {
    console.error('[Files] Register error:', err);
    res.status(500).json({ error: 'Failed to register uploaded file' });
  }
});

router.post('/register-batch', async (req, res) => {
  try {
    if (String(req.user?.email || '').toLowerCase() === 'demo@teledrive.cloud') {
      return res.status(403).json({ error: 'Demo account cannot sync Telegram channels.' });
    }

    const body = req.body || {};
    const folderId = body.folderId ? String(body.folderId) : null;
    const tgChatId = String(body.tgChatId || 'me').trim() || 'me';
    const channelTitle = String(body.channelTitle || 'Saved Messages').trim() || 'Saved Messages';
    const items = Array.isArray(body.items) ? body.items.slice(0, 100) : [];
    const db = getDb();

    if (folderId) {
      const fCheck = await db.execute({
        sql: 'SELECT id FROM folders WHERE id = ? AND user_id = ?',
        args: [folderId, req.user.id],
      });
      if (!fCheck.rows[0]) {
        return res.status(404).json({ error: 'Target folder not found' });
      }
    }

    const existingRes = await db.execute({
      sql: 'SELECT tg_message_id FROM files WHERE user_id = ? AND tg_chat_id = ? AND tg_message_id IS NOT NULL',
      args: [req.user.id, tgChatId],
    });
    const existingMsgIds = new Set(existingRes.rows.map((r) => Number(r.tg_message_id)));

    let syncedCount = 0;
    let skippedCount = 0;
    const addedFiles = [];

    for (const item of items) {
      const msgId = Number(item?.tgMessageId);
      if (!Number.isInteger(msgId) || msgId <= 0) continue;
      if (existingMsgIds.has(msgId)) {
        skippedCount += 1;
        continue;
      }

      const safeName =
        String(item.name || `Telegram_Media_${msgId}`).replace(/[\\/:*?"<>|]/g, '_').slice(0, 180).trim() ||
        `Telegram_Media_${msgId}`;
      const resolvedMime = String(item.mimeType || '').trim() || mime.lookup(safeName) || 'application/octet-stream';
      const size = Math.max(0, Number(item.size) || 0);
      const duration = Math.max(0, Math.round(Number(item.duration) || 0));
      const createdAt =
        item.createdAt && !Number.isNaN(Date.parse(item.createdAt))
          ? new Date(item.createdAt).toISOString()
          : new Date().toISOString();

      const fileId = uuidv4();
      const shareToken = generateToken(12);

      await db.execute({
        sql: `INSERT INTO files (
          id, user_id, folder_id, name, mime_type, size, duration, storage_type,
          tg_chat_id, tg_message_id, is_imported, is_starred, is_trashed,
          share_token, share_access, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'telegram', ?, ?, 1, 0, 0, ?, 'restricted', ?)`,
        args: [fileId, req.user.id, folderId, safeName, resolvedMime, size, duration, tgChatId, msgId, shareToken, createdAt],
      });

      existingMsgIds.add(msgId);
      syncedCount += 1;
      const rowRes = await db.execute({ sql: 'SELECT * FROM files WHERE id = ?', args: [fileId] });
      if (rowRes.rows[0]) addedFiles.push(rowRes.rows[0]);
    }

    res.json({
      syncedCount,
      skippedCount,
      channelTitle,
      files: addedFiles,
    });
  } catch (err) {
    console.error('[Files] Register-batch error:', err);
    res.status(500).json({ error: 'Failed to sync channel files' });
  }
});

// Zero-wait Telegram Channel Link Importer
router.post('/import-link', async (req, res) => {
  try {
    const { url, folderId } = req.body;
    const result = await importTelegramLink({
      userId: req.user.id,
      url,
      folderId: folderId || null,
    });
    res.status(201).json(result);
  } catch (err) {
    console.error('[Import] Error:', err.message);
    res.status(400).json({ error: err.message || 'Failed to import Telegram link' });
  }
});

// Sync files directly from user's Telegram Storage Channel (e.g. TeleDrive Vault / Saved Messages)
router.post('/sync-channel', async (req, res) => {
  try {
    const { folderId, limit } = req.body || {};
    const result = await syncStorageChannel({
      userId: req.user.id,
      folderId: folderId || null,
      limit: Number(limit || 50),
    });
    res.json(result);
  } catch (err) {
    console.error('[SyncChannel] Error:', err.message);
    res.status(400).json({ error: err.message || 'Failed to sync Telegram channel' });
  }
});

function computeUniqueName(rawName, existingLowerSet, isFolder = false) {
  const clean = String(rawName || (isFolder ? 'Folder' : 'file')).trim() || (isFolder ? 'Folder' : 'file');
  let stem = clean;
  let ext = '';
  if (!isFolder) {
    const dot = clean.lastIndexOf('.');
    if (dot > 0) {
      stem = clean.slice(0, dot);
      ext = clean.slice(dot);
    }
  }
  let counter = 1;
  while (counter < 10000) {
    const candidate = `${stem} (${counter})${ext}`;
    if (!existingLowerSet.has(candidate.toLowerCase())) {
      existingLowerSet.add(candidate.toLowerCase());
      return candidate;
    }
    counter += 1;
  }
  const fallback = `${stem}_${Date.now()}${ext}`;
  existingLowerSet.add(fallback.toLowerCase());
  return fallback;
}

// Duplicate Check before Upload
router.post('/check-duplicates', async (req, res) => {
  try {
    const folderId = req.body?.folderId ? String(req.body.folderId) : null;
    const rawNames = Array.isArray(req.body?.names) ? req.body.names.map((n) => String(n)) : [];
    const rawFolderNames = Array.isArray(req.body?.folderNames)
      ? req.body.folderNames.map((n) => String(n))
      : [];

    if (rawNames.length === 0 && rawFolderNames.length === 0) {
      return res.json({ duplicates: [], duplicateFiles: [], duplicateFolders: [] });
    }

    const db = getDb();
    const duplicates = [];
    const duplicateFiles = [];
    const duplicateFolders = [];

    if (rawNames.length > 0) {
      const resRows = await db.execute({
        sql: `SELECT f.id, f.name, f.size, f.folder_id, fl.name AS folder_name
              FROM files f
              LEFT JOIN folders fl ON fl.id = f.folder_id
              WHERE f.user_id = ? AND f.is_trashed = 0
                AND (f.folder_id IS NULL OR fl.is_trashed = 0)
              ORDER BY
                CASE WHEN (f.folder_id = ? OR (? IS NULL AND f.folder_id IS NULL)) THEN 0 ELSE 1 END,
                f.created_at DESC`,
        args: [req.user.id, folderId, folderId],
      });
      const existingMap = new Map();
      const existingLowerSet = new Set();
      for (const r of resRows.rows) {
        const lower = String(r.name).toLowerCase();
        existingLowerSet.add(lower);
        if (!existingMap.has(lower)) {
          existingMap.set(lower, r);
        }
      }
      for (const raw of rawNames) {
        const match = existingMap.get(raw.toLowerCase());
        if (match) {
          duplicates.push(raw);
          duplicateFiles.push({
            id: match.id,
            name: raw,
            existingName: match.name,
            size: Number(match.size || 0),
            existingFolderId: match.folder_id || null,
            existingFolderName: match.folder_name || 'My Drive (Root)',
            sameFolder: String(match.folder_id || '') === String(folderId || ''),
            suggestedName: computeUniqueName(raw, existingLowerSet, false),
          });
        }
      }
    }

    if (rawFolderNames.length > 0) {
      const folderRows = await db.execute({
        sql: folderId
          ? 'SELECT id, name FROM folders WHERE user_id = ? AND is_trashed = 0 AND parent_id = ? ORDER BY created_at DESC'
          : 'SELECT id, name FROM folders WHERE user_id = ? AND is_trashed = 0 AND parent_id IS NULL ORDER BY created_at DESC',
        args: folderId ? [req.user.id, folderId] : [req.user.id],
      });
      const existingFolderMap = new Map();
      const existingFolderLowerSet = new Set();
      for (const r of folderRows.rows) {
        const lower = String(r.name).toLowerCase();
        existingFolderLowerSet.add(lower);
        if (!existingFolderMap.has(lower)) {
          existingFolderMap.set(lower, r);
        }
      }
      for (const raw of rawFolderNames) {
        const match = existingFolderMap.get(raw.toLowerCase());
        if (match) {
          duplicateFolders.push({
            id: match.id,
            name: raw,
            existingName: match.name,
            suggestedName: computeUniqueName(raw, existingFolderLowerSet, true),
          });
        }
      }
    }

    res.json({ duplicates, duplicateFiles, duplicateFolders });
  } catch (err) {
    console.error('[CheckDuplicates] Error:', err);
    res.status(500).json({ error: 'Duplicate check failed' });
  }
});

// Bulk File Actions
router.post('/bulk', async (req, res) => {
  try {
    const fileIds = Array.isArray(req.body?.fileIds) ? req.body.fileIds.map(String) : [];
    const action = String(req.body?.action || '');
    const folderId = req.body?.folderId ? String(req.body.folderId) : null;

    if (fileIds.length === 0) return res.status(400).json({ error: 'No files selected' });

    const db = getDb();
    const placeholders = fileIds.map(() => '?').join(',');
    const ownedRes = await db.execute({
      sql: `SELECT * FROM files WHERE user_id = ? AND id IN (${placeholders})`,
      args: [req.user.id, ...fileIds],
    });
    const owned = ownedRes.rows;
    if (owned.length === 0) return res.status(404).json({ error: 'No matching files found' });

    const now = new Date().toISOString();

    let bulkExtra = {};
    if (action === 'trash') {
      for (const f of owned) {
        await db.execute({
          sql: 'UPDATE files SET is_trashed = 1, trashed_at = ? WHERE id = ?',
          args: [now, f.id],
        });
      }
    } else if (action === 'restore') {
      for (const f of owned) {
        await db.execute({
          sql: 'UPDATE files SET is_trashed = 0, trashed_at = NULL WHERE id = ?',
          args: [f.id],
        });
      }
    } else if (action === 'star' || action === 'unstar') {
      const val = action === 'star' ? 1 : 0;
      for (const f of owned) {
        await db.execute({
          sql: 'UPDATE files SET is_starred = ? WHERE id = ?',
          args: [val, f.id],
        });
      }
    } else if (action === 'move') {
      for (const f of owned) {
        await db.execute({
          sql: 'UPDATE files SET folder_id = ? WHERE id = ?',
          args: [folderId, f.id],
        });
      }
    } else if (action === 'delete') {
      const skipTelegram = req.query.skipTelegram === '1' || req.body?.skipTelegram === true;
      const delRes = await permanentlyDeleteFiles(db, req.user.id, owned, { skipTelegram });
      bulkExtra = {
        telegramDeleted: delRes.telegramDeleted,
        telegramWarning: delRes.telegramWarning,
        telegramRefs: delRes.telegramRefs || [],
      };
    } else {
      return res.status(400).json({ error: 'Unsupported bulk action' });
    }

    res.json({ ok: true, affected: owned.length, ...bulkExtra });
  } catch (err) {
    console.error('[Bulk] Error:', err);
    res.status(500).json({ error: 'Bulk action failed' });
  }
});

// Empty Trash (permanently deletes all trashed files & folders, including nested folder contents)
router.delete('/trash/empty', async (req, res) => {
  try {
    const db = getDb();
    const trashedFilesRes = await db.execute({
      sql: 'SELECT * FROM files WHERE user_id = ? AND is_trashed = 1',
      args: [req.user.id],
    });

    const trashedFoldersRes = await db.execute({
      sql: 'SELECT id FROM folders WHERE user_id = ? AND is_trashed = 1',
      args: [req.user.id],
    });
    const trashedRootFolderIds = trashedFoldersRes.rows.map((r) => String(r.id));
    const allTrashedFolderIds =
      trashedRootFolderIds.length > 0
        ? await collectFolderTreeIds(db, req.user.id, trashedRootFolderIds)
        : [];

    let nestedFolderFiles = [];
    if (allTrashedFolderIds.length > 0) {
      const folderPlaceholders = allTrashedFolderIds.map(() => '?').join(',');
      const nestedRes = await db.execute({
        sql: `SELECT * FROM files WHERE user_id = ? AND folder_id IN (${folderPlaceholders})`,
        args: [req.user.id, ...allTrashedFolderIds],
      });
      nestedFolderFiles = nestedRes.rows;
    }

    const combinedFiles = [...trashedFilesRes.rows, ...nestedFolderFiles];
    const skipTelegram = req.query.skipTelegram === '1' || req.body?.skipTelegram === true;
    const delRes = await permanentlyDeleteFiles(db, req.user.id, combinedFiles, { skipTelegram });

    if (allTrashedFolderIds.length > 0) {
      const folderPlaceholders = allTrashedFolderIds.map(() => '?').join(',');
      await db.execute({
        sql: `DELETE FROM folders WHERE user_id = ? AND id IN (${folderPlaceholders})`,
        args: [req.user.id, ...allTrashedFolderIds],
      });
    }

    res.json({
      ok: true,
      deletedFiles: delRes.deletedFiles,
      deletedFolders: allTrashedFolderIds.length,
      telegramDeleted: delRes.telegramDeleted,
      telegramWarning: delRes.telegramWarning,
      telegramRefs: delRes.telegramRefs || [],
    });
  } catch (err) {
    console.error('[EmptyTrash] Error:', err);
    res.status(500).json({ error: 'Failed to empty trash' });
  }
});

router.post('/:id/instant-replace', async (req, res) => {
  try {
    const db = getDb();
    const existing = await db.execute({
      sql: 'SELECT * FROM files WHERE id = ? AND user_id = ? AND is_trashed = 0',
      args: [req.params.id, req.user.id],
    });
    const file = existing.rows[0];
    if (!file) {
      return res.status(404).json({ error: 'Existing file not found' });
    }

    const targetFolderId = req.body?.folderId ? String(req.body.folderId) : null;
    if (targetFolderId) {
      const fCheck = await db.execute({
        sql: 'SELECT id FROM folders WHERE id = ? AND user_id = ? AND is_trashed = 0',
        args: [targetFolderId, req.user.id],
      });
      if (!fCheck.rows[0]) {
        return res.status(404).json({ error: 'Target folder not found' });
      }
    }

    const cleanName = req.body?.name ? String(req.body.name).trim() : file.name;
    if (!cleanName) {
      return res.status(400).json({ error: 'File name cannot be empty' });
    }

    const now = new Date().toISOString();
    await db.execute({
      sql: 'UPDATE files SET folder_id = ?, name = ?, created_at = ? WHERE id = ? AND user_id = ?',
      args: [targetFolderId, cleanName, now, file.id, req.user.id],
    });

    const updated = await db.execute({ sql: 'SELECT * FROM files WHERE id = ?', args: [file.id] });
    res.json({ ok: true, file: updated.rows[0], replacedInstantly: true });
  } catch (err) {
    console.error('[Files] Instant replace error:', err);
    res.status(500).json({ error: 'Failed to instant-replace file' });
  }
});

router.get('/:id/info', async (req, res) => {
  try {
    const db = getDb();
    const result = await db.execute({
      sql: 'SELECT * FROM files WHERE id = ? AND user_id = ?',
      args: [req.params.id, req.user.id],
    });
    const file = result.rows[0];
    if (!file) return res.status(404).json({ error: 'File not found' });
    res.json({ file });
  } catch {
    res.status(500).json({ error: 'Failed to load file info' });
  }
});

router.patch('/:id', async (req, res) => {
  try {
    const db = getDb();
    const existing = await db.execute({ sql: 'SELECT * FROM files WHERE id = ?', args: [req.params.id] });
    const file = existing.rows[0];
    if (!file) return res.status(404).json({ error: 'File not found' });

    const isOwner = file.user_id === req.user.id;
    let isEditor = false;
    if (!isOwner) {
      const shareRes = await db.execute({
        sql: "SELECT role FROM file_shares WHERE file_id = ? AND LOWER(shared_with_email) = LOWER(?) AND role = 'editor'",
        args: [file.id, req.user.email],
      });
      isEditor = Boolean(shareRes.rows[0]);
    }

    if (!isOwner && !isEditor) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const updates = [];
    const args = [];

    if (req.body.name !== undefined) {
      const clean = String(req.body.name).trim();
      if (!clean) return res.status(400).json({ error: 'File name cannot be empty' });
      updates.push('name = ?');
      args.push(clean);
    }

    if (isOwner) {
      if (req.body.folder_id !== undefined) {
        updates.push('folder_id = ?');
        args.push(req.body.folder_id || null);
      }
      if (req.body.is_starred !== undefined) {
        updates.push('is_starred = ?');
        args.push(req.body.is_starred ? 1 : 0);
      }
      if (req.body.is_trashed !== undefined) {
        const trashed = req.body.is_trashed ? 1 : 0;
        updates.push('is_trashed = ?, trashed_at = ?');
        args.push(trashed, trashed ? new Date().toISOString() : null);
      }
    }

    if (updates.length > 0) {
      args.push(req.params.id);
      await db.execute({
        sql: `UPDATE files SET ${updates.join(', ')} WHERE id = ?`,
        args,
      });
    }

    const updated = await db.execute({ sql: 'SELECT * FROM files WHERE id = ?', args: [req.params.id] });
    res.json({ file: updated.rows[0] });
  } catch (err) {
    console.error('[Files] Patch error:', err);
    res.status(500).json({ error: 'Failed to update file' });
  }
});

router.post('/:id/restore', async (req, res) => {
  try {
    const db = getDb();
    await db.execute({
      sql: 'UPDATE files SET is_trashed = 0, trashed_at = NULL WHERE id = ? AND user_id = ?',
      args: [req.params.id, req.user.id],
    });
    const updated = await db.execute({ sql: 'SELECT * FROM files WHERE id = ?', args: [req.params.id] });
    res.json({ file: updated.rows[0] });
  } catch {
    res.status(500).json({ error: 'Failed to restore file' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const db = getDb();
    const existing = await db.execute({
      sql: 'SELECT * FROM files WHERE id = ? AND user_id = ?',
      args: [req.params.id, req.user.id],
    });
    const file = existing.rows[0];
    if (!file) return res.status(404).json({ error: 'File not found' });

    const skipTelegram = req.query.skipTelegram === '1' || req.body?.skipTelegram === true;
    const delRes = await permanentlyDeleteFiles(db, req.user.id, [file], { skipTelegram });

    res.json({
      ok: true,
      telegramDeleted: delRes.telegramDeleted,
      telegramWarning: delRes.telegramWarning,
      telegramRefs: delRes.telegramRefs || [],
    });
  } catch (err) {
    console.error('[Files] Delete error:', err);
    res.status(500).json({ error: 'Failed to delete file' });
  }
});

module.exports = router;

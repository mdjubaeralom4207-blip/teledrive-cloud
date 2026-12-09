const express = require('express');
const fs = require('fs');
const { getDb } = require('../db');
const { requireAuth } = require('../middleware/auth');
const {
  initUpload,
  appendChunk,
  completeUpload,
  getUploadStatus,
  cancelUpload,
} = require('../telegram/upload');
const { importTelegramLink } = require('../telegram/importer');
const { getClientForUser, resolveEntityWithFallback } = require('../telegram/manager');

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

router.get('/', async (req, res) => {
  try {
    const db = getDb();
    const section = String(req.query.section || 'drive');
    const folderId = req.query.folderId ? String(req.query.folderId) : null;
    const category = String(req.query.category || 'all');
    const search = String(req.query.search || '').trim().toLowerCase();
    const sort = String(req.query.sort || 'date-desc');

    if (section === 'shared') {
      const catClause = buildCategoryClause(category, 'f');
      const orderClause = buildOrderClause(sort, 'f');
      const args = [req.user.email];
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
      return res.json({ files: result.rows });
    }

    const conditions = ['user_id = ?'];
    const args = [req.user.id];

    if (section === 'trash') {
      conditions.push('is_trashed = 1');
    } else {
      conditions.push('is_trashed = 0');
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

    res.json({ files: result.rows });
  } catch (err) {
    console.error('[Files] List error:', err);
    res.status(500).json({ error: 'Failed to load files' });
  }
});

// Chunked Upload Endpoints
router.post('/upload/init', async (req, res) => {
  try {
    const { folderId, name, size, mimeType, totalChunks, chunkSize } = req.body;
    if (!name) return res.status(400).json({ error: 'File name is required' });
    const result = await initUpload({
      userId: req.user.id,
      folderId: folderId || null,
      name,
      size: Number(size || 0),
      mimeType,
      totalChunks: Number(totalChunks || 1),
      chunkSize: Number(chunkSize || 0),
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Upload initialization failed' });
  }
});

router.post(
  '/upload/:uploadId/chunk',
  express.raw({ type: 'application/octet-stream', limit: '12mb' }),
  async (req, res) => {
    try {
      const chunkIndex = req.query.index || req.headers['x-chunk-index'] || 0;
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
      const result = await appendChunk(req.params.uploadId, chunkIndex, buf);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message || 'Chunk upload failed' });
    }
  }
);

router.post('/upload/:uploadId/complete', async (req, res) => {
  try {
    const result = await completeUpload(req.params.uploadId);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Failed to finalize upload' });
  }
});

router.get('/upload/:uploadId/status', (req, res) => {
  const status = getUploadStatus(req.params.uploadId);
  if (!status) return res.status(404).json({ error: 'Upload job not found' });
  res.json(status);
});

router.delete('/upload/:uploadId', async (req, res) => {
  await cancelUpload(req.params.uploadId);
  res.json({ ok: true });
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

    if (file.storage_type === 'local' && file.local_path) {
      await fs.promises.unlink(file.local_path).catch(() => {});
    } else if (file.storage_type === 'telegram' && file.tg_message_id) {
      try {
        const client = await getClientForUser(req.user.id);
        if (client) {
          const targetEntity = await resolveEntityWithFallback(client, file.tg_chat_id || 'me');
          await client.deleteMessages(targetEntity, [Number(file.tg_message_id)], {
            revoke: true,
          });
        }
      } catch (e) {
        console.warn('[Files] Telegram message delete skipped:', e.message);
      }
    }

    await db.execute({ sql: 'DELETE FROM file_shares WHERE file_id = ?', args: [file.id] });
    await db.execute({ sql: 'DELETE FROM access_requests WHERE file_id = ?', args: [file.id] });
    await db.execute({ sql: 'DELETE FROM files WHERE id = ?', args: [file.id] });

    res.json({ ok: true });
  } catch (err) {
    console.error('[Files] Delete error:', err);
    res.status(500).json({ error: 'Failed to delete file' });
  }
});

module.exports = router;

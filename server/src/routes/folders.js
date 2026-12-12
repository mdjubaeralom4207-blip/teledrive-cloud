const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { collectFolderTreeIds, permanentlyDeleteFiles } = require('../telegram/delete');

const router = express.Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  try {
    const db = getDb();
    const parentId = req.query.parentId ? String(req.query.parentId) : null;
    const section = String(req.query.section || 'drive');
    const search = String(req.query.search || '').trim().toLowerCase();

    let sql;
    let args;

    if (section === 'trash') {
      sql = 'SELECT * FROM folders WHERE user_id = ? AND is_trashed = 1 ORDER BY trashed_at DESC';
      args = [req.user.id];
    } else if (section === 'starred') {
      sql = 'SELECT * FROM folders WHERE user_id = ? AND is_trashed = 0 AND is_starred = 1 ORDER BY name ASC';
      args = [req.user.id];
    } else if (section === 'shared' || section === 'imported') {
      return res.json({ folders: [] });
    } else if (search) {
      sql = 'SELECT * FROM folders WHERE user_id = ? AND is_trashed = 0 AND LOWER(name) LIKE ? ORDER BY name ASC';
      args = [req.user.id, `%${search}%`];
    } else if (parentId) {
      sql = 'SELECT * FROM folders WHERE user_id = ? AND is_trashed = 0 AND parent_id = ? ORDER BY name ASC';
      args = [req.user.id, parentId];
    } else {
      sql = 'SELECT * FROM folders WHERE user_id = ? AND is_trashed = 0 AND parent_id IS NULL ORDER BY name ASC';
      args = [req.user.id];
    }

    const result = await db.execute({ sql, args });
    res.json({ folders: result.rows });
  } catch (err) {
    console.error('[Folders] List error:', err);
    res.status(500).json({ error: 'Failed to load folders' });
  }
});

router.get('/all', async (req, res) => {
  try {
    const db = getDb();
    const result = await db.execute({
      sql: 'SELECT id, parent_id, name, color FROM folders WHERE user_id = ? AND is_trashed = 0 ORDER BY name ASC',
      args: [req.user.id],
    });
    res.json({ folders: result.rows });
  } catch (err) {
    console.error('[Folders] List all error:', err);
    res.status(500).json({ error: 'Failed to load all folders' });
  }
});

router.get('/:id/breadcrumbs', async (req, res) => {
  try {
    const db = getDb();
    const chain = [];
    let currentId = req.params.id;
    let guard = 0;

    while (currentId && guard < 20) {
      guard += 1;
      const result = await db.execute({
        sql: 'SELECT id, name, parent_id, color FROM folders WHERE id = ? AND user_id = ?',
        args: [currentId, req.user.id],
      });
      const row = result.rows[0];
      if (!row) break;
      chain.unshift(row);
      currentId = row.parent_id;
    }

    res.json({ breadcrumbs: chain });
  } catch (err) {
    console.error('[Folders] Breadcrumbs error:', err);
    res.status(500).json({ error: 'Failed to load folder path' });
  }
});

router.post('/', async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    const color =
      req.body.color === undefined
        ? '#2563eb'
        : req.body.color
        ? String(req.body.color).trim()
        : '';
    const parentId = req.body.parentId ? String(req.body.parentId) : null;

    if (!name) {
      return res.status(400).json({ error: 'Folder name is required' });
    }

    const db = getDb();
    if (parentId) {
      const parentCheck = await db.execute({
        sql: 'SELECT id FROM folders WHERE id = ? AND user_id = ?',
        args: [parentId, req.user.id],
      });
      if (!parentCheck.rows[0]) {
        return res.status(404).json({ error: 'Parent folder not found' });
      }
    }

    const id = uuidv4();
    const now = new Date().toISOString();
    await db.execute({
      sql: 'INSERT INTO folders (id, user_id, parent_id, name, color, is_starred, is_trashed, created_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?)',
      args: [id, req.user.id, parentId, name, color, now],
    });

    const created = await db.execute({ sql: 'SELECT * FROM folders WHERE id = ?', args: [id] });
    res.status(201).json({ folder: created.rows[0] });
  } catch (err) {
    console.error('[Folders] Create error:', err);
    res.status(500).json({ error: 'Failed to create folder' });
  }
});

router.patch('/:id', async (req, res) => {
  try {
    const db = getDb();
    const existing = await db.execute({
      sql: 'SELECT * FROM folders WHERE id = ? AND user_id = ?',
      args: [req.params.id, req.user.id],
    });
    const folder = existing.rows[0];
    if (!folder) return res.status(404).json({ error: 'Folder not found' });

    const updates = [];
    const args = [];

    if (req.body.name !== undefined) {
      const clean = String(req.body.name).trim();
      if (!clean) return res.status(400).json({ error: 'Folder name cannot be empty' });
      updates.push('name = ?');
      args.push(clean);
    }
    if (req.body.color !== undefined) {
      updates.push('color = ?');
      args.push(req.body.color ? String(req.body.color).trim() : '');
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
    if (req.body.parent_id !== undefined) {
      const targetParentId = req.body.parent_id ? String(req.body.parent_id) : null;
      if (targetParentId) {
        if (targetParentId === String(req.params.id)) {
          return res.status(400).json({ error: 'Cannot move a folder into itself' });
        }
        const destCheck = await db.execute({
          sql: 'SELECT id FROM folders WHERE id = ? AND user_id = ? AND is_trashed = 0',
          args: [targetParentId, req.user.id],
        });
        if (!destCheck.rows[0]) {
          return res.status(404).json({ error: 'Destination folder not found' });
        }
        const subtree = await collectFolderTreeIds(db, req.user.id, [req.params.id]);
        if (subtree.includes(targetParentId)) {
          return res.status(400).json({ error: 'Cannot move a folder into one of its own subfolders' });
        }
      }
      updates.push('parent_id = ?');
      args.push(targetParentId);
    }

    if (updates.length > 0) {
      args.push(req.params.id, req.user.id);
      await db.execute({
        sql: `UPDATE folders SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`,
        args,
      });
    }

    const updated = await db.execute({ sql: 'SELECT * FROM folders WHERE id = ?', args: [req.params.id] });
    res.json({ folder: updated.rows[0] });
  } catch (err) {
    console.error('[Folders] Patch error:', err);
    res.status(500).json({ error: 'Failed to update folder' });
  }
});

router.post('/:id/restore', async (req, res) => {
  try {
    const db = getDb();
    await db.execute({
      sql: 'UPDATE folders SET is_trashed = 0, trashed_at = NULL WHERE id = ? AND user_id = ?',
      args: [req.params.id, req.user.id],
    });
    const updated = await db.execute({ sql: 'SELECT * FROM folders WHERE id = ?', args: [req.params.id] });
    res.json({ folder: updated.rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to restore folder' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const db = getDb();
    const existing = await db.execute({
      sql: 'SELECT id FROM folders WHERE id = ? AND user_id = ?',
      args: [req.params.id, req.user.id],
    });
    if (!existing.rows[0]) return res.status(404).json({ error: 'Folder not found' });

    const allFolderIds = await collectFolderTreeIds(db, req.user.id, [req.params.id]);
    const folderPlaceholders = allFolderIds.map(() => '?').join(',');

    const folderFilesRes = await db.execute({
      sql: `SELECT * FROM files WHERE user_id = ? AND folder_id IN (${folderPlaceholders})`,
      args: [req.user.id, ...allFolderIds],
    });

    const skipTelegram = req.query.skipTelegram === '1' || req.body?.skipTelegram === true;
    const delRes = await permanentlyDeleteFiles(db, req.user.id, folderFilesRes.rows, { skipTelegram });

    await db.execute({
      sql: `DELETE FROM folders WHERE user_id = ? AND id IN (${folderPlaceholders})`,
      args: [req.user.id, ...allFolderIds],
    });

    res.json({ ok: true, deletedFolders: allFolderIds.length, ...delRes });
  } catch (err) {
    console.error('[Folders] Delete error:', err);
    res.status(500).json({ error: 'Failed to delete folder' });
  }
});

module.exports = router;

const express = require('express');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { JWT_SECRET } = require('../config');
const { getDb } = require('../db');
const { hashPassword, verifyPassword, generateToken } = require('../crypto');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();

const shareUnlockLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyPrefix: 'share-unlock',
  message: 'Too many password attempts. Please try again later.',
});
const shareRequestLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyPrefix: 'share-request',
  message: 'Too many access requests. Please try again later.',
});

function signShareUnlockToken(scope, targetId) {
  return jwt.sign({ type: 'share_unlock', scope, targetId }, JWT_SECRET, { expiresIn: '6h' });
}

function decodeShareUnlockToken(token, expectedScope) {
  if (!token) return null;
  try {
    const payload = jwt.verify(String(token), JWT_SECRET);
    if (payload?.type === 'share_unlock' && payload?.scope === expectedScope && payload?.targetId) {
      return payload.targetId;
    }
    return null;
  } catch {
    return null;
  }
}

function verifyShareUnlockToken(token, expectedScope, expectedTargetId) {
  const targetId = decodeShareUnlockToken(token, expectedScope);
  return targetId !== null && String(targetId) === String(expectedTargetId);
}

function isExpired(isoDate) {
  if (!isoDate) return false;
  return new Date(isoDate).getTime() < Date.now();
}

// ==========================================
// PUBLIC FILE SHARING ROUTES (Before /:fileId)
// ==========================================
router.get('/public/:shareToken', optionalAuth, async (req, res) => {
  try {
    const db = getDb();
    const resFile = await db.execute({
      sql: `SELECT f.*, u.full_name AS owner_name, u.email AS owner_email
            FROM files f
            JOIN users u ON u.id = f.user_id
            WHERE f.share_token = ? AND f.is_trashed = 0`,
      args: [req.params.shareToken],
    });
    const file = resFile.rows[0];
    if (!file) return res.status(404).json({ error: 'Shared file not found or removed' });

    const isOwner = req.user && req.user.id === file.user_id;
    let isInvited = false;
    if (req.user) {
      const invite = await db.execute({
        sql: 'SELECT role FROM file_shares WHERE file_id = ? AND LOWER(shared_with_email) = LOWER(?)',
        args: [file.id, req.user.email],
      });
      isInvited = Boolean(invite.rows[0]);
    }

    if (!isOwner && isExpired(file.share_expires_at)) {
      return res.status(410).json({ expired: true, error: 'This share link has expired' });
    }

    if (file.share_access === 'public' || isOwner || isInvited) {
      if (file.share_access === 'public' && file.share_password_hash && !isOwner && !isInvited) {
        const unlockToken = req.query.unlock ? String(req.query.unlock) : '';
        if (!verifyShareUnlockToken(unlockToken, 'file', file.id)) {
          return res.json({
            restricted: false,
            passwordRequired: true,
            fileName: file.name,
            ownerName: file.owner_name,
          });
        }
      }

      const grantedToken =
        file.share_password_hash && (isOwner || isInvited)
          ? signShareUnlockToken('file', file.id)
          : req.query.unlock
          ? String(req.query.unlock)
          : null;

      return res.json({
        restricted: false,
        passwordRequired: false,
        unlockToken: grantedToken,
        file: {
          id: file.id,
          name: file.name,
          mime_type: file.mime_type,
          size: file.size,
          duration: file.duration,
          thumbnail: file.thumbnail,
          storage_type: file.storage_type,
          share_token: file.share_token,
          share_access: file.share_access,
          share_expires_at: file.share_expires_at,
          owner_name: file.owner_name,
          created_at: file.created_at,
        },
      });
    }

    return res.json({
      restricted: true,
      fileId: file.id,
      fileName: file.name,
      ownerName: file.owner_name,
    });
  } catch (err) {
    console.error('[Share] Public fetch error:', err);
    res.status(500).json({ error: 'Failed to load shared file' });
  }
});

router.post('/public/:shareToken/unlock', shareUnlockLimiter, async (req, res) => {
  try {
    const db = getDb();
    const resFile = await db.execute({
      sql: 'SELECT id, share_password_hash, share_expires_at, share_access FROM files WHERE share_token = ? AND is_trashed = 0',
      args: [req.params.shareToken],
    });
    const file = resFile.rows[0];
    if (!file) return res.status(404).json({ error: 'Shared file not found' });
    if (isExpired(file.share_expires_at)) {
      return res.status(410).json({ error: 'This share link has expired' });
    }
    if (!file.share_password_hash) {
      return res.json({ ok: true, unlockToken: signShareUnlockToken('file', file.id) });
    }

    const valid = await verifyPassword(String(req.body.password || ''), file.share_password_hash);
    if (!valid) return res.status(401).json({ error: 'Incorrect password' });

    res.json({ ok: true, unlockToken: signShareUnlockToken('file', file.id) });
  } catch {
    res.status(500).json({ error: 'Failed to unlock shared file' });
  }
});

router.post('/public/:shareToken/request', shareRequestLimiter, optionalAuth, async (req, res) => {
  try {
    const db = getDb();
    const resFile = await db.execute({
      sql: 'SELECT id, user_id, name FROM files WHERE share_token = ? AND is_trashed = 0',
      args: [req.params.shareToken],
    });
    const file = resFile.rows[0];
    if (!file) return res.status(404).json({ error: 'File not found' });

    const requesterEmail = String(req.body.email || req.user?.email || '').trim().toLowerCase();
    const requesterName = String(req.body.name || req.user?.full_name || 'Guest').trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(requesterEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address' });
    }

    const existing = await db.execute({
      sql: "SELECT id FROM access_requests WHERE file_id = ? AND LOWER(requester_email) = LOWER(?) AND status = 'pending'",
      args: [file.id, requesterEmail],
    });
    if (existing.rows[0]) {
      return res.json({ ok: true, message: 'Access request already submitted' });
    }

    await db.execute({
      sql: `INSERT INTO access_requests (id, file_id, owner_id, requester_email, requester_name, status, created_at)
            VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
      args: [uuidv4(), file.id, file.user_id, requesterEmail, requesterName, new Date().toISOString()],
    });

    res.status(201).json({ ok: true, message: 'Access request sent to file owner' });
  } catch (err) {
    console.error('[Share] Request access error:', err);
    res.status(500).json({ error: 'Failed to submit access request' });
  }
});

// ==========================================
// PUBLIC FOLDER SHARING ROUTES
// ==========================================
router.get('/public-folder/:shareToken', optionalAuth, async (req, res) => {
  try {
    const db = getDb();
    const resFolder = await db.execute({
      sql: `SELECT fo.*, u.full_name AS owner_name
            FROM folders fo
            JOIN users u ON u.id = fo.user_id
            WHERE fo.share_token = ? AND fo.is_trashed = 0`,
      args: [req.params.shareToken],
    });
    const folder = resFolder.rows[0];
    if (!folder) return res.status(404).json({ error: 'Shared folder not found' });

    const isOwner = req.user && req.user.id === folder.user_id;
    if (!isOwner && isExpired(folder.share_expires_at)) {
      return res.status(410).json({ expired: true, error: 'This folder share link has expired' });
    }

    if (folder.share_access !== 'public' && !isOwner) {
      return res.json({
        restricted: true,
        folderName: folder.name,
        ownerName: folder.owner_name,
      });
    }

    if (folder.share_password_hash && !isOwner) {
      const unlockToken = req.query.unlock ? String(req.query.unlock) : '';
      if (!verifyShareUnlockToken(unlockToken, 'folder', folder.id)) {
        return res.json({
          restricted: false,
          passwordRequired: true,
          folderName: folder.name,
          ownerName: folder.owner_name,
        });
      }
    }

    const requestedSubId = req.query.subFolderId ? String(req.query.subFolderId).trim() : '';
    let activeFolder = folder;
    let breadcrumbs = [{ id: folder.id, name: folder.name }];

    if (requestedSubId && requestedSubId !== String(folder.id)) {
      const chain = [];
      let cursorId = requestedSubId;
      let guard = 0;
      let reachedRoot = false;

      while (cursorId && guard < 20) {
        guard += 1;
        const subRes = await db.execute({
          sql: 'SELECT id, name, parent_id, color, is_trashed, created_at FROM folders WHERE id = ? AND user_id = ?',
          args: [cursorId, folder.user_id],
        });
        const node = subRes.rows[0];
        if (!node || node.is_trashed) break;
        chain.unshift({ id: node.id, name: node.name });
        if (String(node.id) === String(folder.id)) {
          reachedRoot = true;
          break;
        }
        if (guard === 1) {
          activeFolder = node;
        }
        cursorId = node.parent_id;
      }

      if (!reachedRoot) {
        return res.status(404).json({ error: 'Subfolder not found in this shared folder' });
      }
      breadcrumbs = chain;
    }

    const [subfoldersRes, filesRes] = await Promise.all([
      db.execute({
        sql: 'SELECT id, name, color, created_at FROM folders WHERE user_id = ? AND parent_id = ? AND is_trashed = 0 ORDER BY name ASC',
        args: [folder.user_id, activeFolder.id],
      }),
      db.execute({
        sql: 'SELECT id, name, mime_type, size, duration, thumbnail, created_at FROM files WHERE user_id = ? AND folder_id = ? AND is_trashed = 0 ORDER BY created_at DESC',
        args: [folder.user_id, activeFolder.id],
      }),
    ]);

    const folderAccessToken = signShareUnlockToken('folder', folder.id);
    res.json({
      restricted: false,
      passwordRequired: false,
      folderAccessToken,
      folder: {
        id: folder.id,
        name: folder.name,
        color: folder.color,
        owner_name: folder.owner_name,
        share_expires_at: folder.share_expires_at,
        created_at: folder.created_at,
      },
      activeFolder: {
        id: activeFolder.id,
        name: activeFolder.name,
        color: activeFolder.color,
      },
      breadcrumbs,
      subfolders: subfoldersRes.rows,
      files: filesRes.rows,
    });
  } catch (err) {
    console.error('[Share] Public folder fetch error:', err);
    res.status(500).json({ error: 'Failed to load shared folder' });
  }
});

router.post('/public-folder/:shareToken/unlock', shareUnlockLimiter, async (req, res) => {
  try {
    const db = getDb();
    const resFolder = await db.execute({
      sql: 'SELECT id, share_password_hash, share_expires_at FROM folders WHERE share_token = ? AND is_trashed = 0',
      args: [req.params.shareToken],
    });
    const folder = resFolder.rows[0];
    if (!folder) return res.status(404).json({ error: 'Shared folder not found' });
    if (isExpired(folder.share_expires_at)) {
      return res.status(410).json({ error: 'This folder share link has expired' });
    }
    if (!folder.share_password_hash) {
      return res.json({ ok: true, unlockToken: signShareUnlockToken('folder', folder.id) });
    }

    const valid = await verifyPassword(String(req.body.password || ''), folder.share_password_hash);
    if (!valid) return res.status(401).json({ error: 'Incorrect password' });

    res.json({ ok: true, unlockToken: signShareUnlockToken('folder', folder.id) });
  } catch {
    res.status(500).json({ error: 'Failed to unlock folder' });
  }
});

// ==========================================
// OWNER SHARING MANAGEMENT ROUTES (Auth Required)
// ==========================================
router.use(requireAuth);

// Folder Share Settings (MUST come before /:fileId)
router.get('/folder/:folderId', async (req, res) => {
  try {
    const db = getDb();
    const resFolder = await db.execute({
      sql: 'SELECT * FROM folders WHERE id = ? AND user_id = ?',
      args: [req.params.folderId, req.user.id],
    });
    let folder = resFolder.rows[0];
    if (!folder) return res.status(404).json({ error: 'Folder not found' });

    if (!folder.share_token) {
      const token = generateToken(12);
      await db.execute({
        sql: 'UPDATE folders SET share_token = ? WHERE id = ?',
        args: [token, folder.id],
      });
      folder = { ...folder, share_token: token };
    }

    res.json({
      folder: {
        id: folder.id,
        name: folder.name,
        share_token: folder.share_token,
        share_access: folder.share_access || 'restricted',
        has_password: Boolean(folder.share_password_hash),
        share_expires_at: folder.share_expires_at || null,
      },
      owner: {
        fullName: req.user.full_name,
        email: req.user.email,
      },
    });
  } catch (err) {
    console.error('[Share] Folder settings error:', err);
    res.status(500).json({ error: 'Failed to load folder sharing settings' });
  }
});

router.patch('/folder/:folderId/access', async (req, res) => {
  try {
    const db = getDb();
    const resFolder = await db.execute({
      sql: 'SELECT id FROM folders WHERE id = ? AND user_id = ?',
      args: [req.params.folderId, req.user.id],
    });
    if (!resFolder.rows[0]) return res.status(404).json({ error: 'Folder not found' });

    const updates = [];
    const args = [];

    if (req.body.shareAccess !== undefined) {
      updates.push('share_access = ?');
      args.push(req.body.shareAccess === 'public' ? 'public' : 'restricted');
    }
    if (req.body.clearPassword) {
      updates.push('share_password_hash = NULL');
    } else if (typeof req.body.password === 'string' && req.body.password.trim()) {
      updates.push('share_password_hash = ?');
      args.push(await hashPassword(req.body.password.trim()));
    }
    if (req.body.expiresInHours !== undefined) {
      const hrs = Number(req.body.expiresInHours);
      if (!hrs || hrs <= 0) {
        updates.push('share_expires_at = NULL');
      } else {
        updates.push('share_expires_at = ?');
        args.push(new Date(Date.now() + hrs * 3600 * 1000).toISOString());
      }
    }

    if (updates.length > 0) {
      args.push(req.params.folderId, req.user.id);
      await db.execute({
        sql: `UPDATE folders SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`,
        args,
      });
    }

    const updated = await db.execute({ sql: 'SELECT * FROM folders WHERE id = ?', args: [req.params.folderId] });
    const f = updated.rows[0];
    res.json({
      ok: true,
      share_access: f.share_access,
      has_password: Boolean(f.share_password_hash),
      share_expires_at: f.share_expires_at || null,
    });
  } catch (err) {
    console.error('[Share] Folder access update error:', err);
    res.status(500).json({ error: 'Failed to update folder share settings' });
  }
});

// File Share Settings
router.get('/:fileId', async (req, res) => {
  try {
    const db = getDb();
    const fileRes = await db.execute({
      sql: 'SELECT * FROM files WHERE id = ? AND user_id = ?',
      args: [req.params.fileId, req.user.id],
    });
    const file = fileRes.rows[0];
    if (!file) return res.status(404).json({ error: 'File not found' });

    const peopleRes = await db.execute({
      sql: 'SELECT * FROM file_shares WHERE file_id = ? ORDER BY created_at DESC',
      args: [file.id],
    });
    const requestsRes = await db.execute({
      sql: "SELECT * FROM access_requests WHERE file_id = ? AND status = 'pending' ORDER BY created_at DESC",
      args: [file.id],
    });

    res.json({
      file: {
        id: file.id,
        name: file.name,
        share_token: file.share_token,
        share_access: file.share_access,
        has_password: Boolean(file.share_password_hash),
        share_expires_at: file.share_expires_at || null,
      },
      owner: {
        fullName: req.user.full_name,
        email: req.user.email,
      },
      people: peopleRes.rows,
      requests: requestsRes.rows,
    });
  } catch (err) {
    console.error('[Share] Get settings error:', err);
    res.status(500).json({ error: 'Failed to load sharing settings' });
  }
});

router.patch('/:fileId/access', async (req, res) => {
  try {
    const db = getDb();
    const fileRes = await db.execute({
      sql: 'SELECT id FROM files WHERE id = ? AND user_id = ?',
      args: [req.params.fileId, req.user.id],
    });
    if (!fileRes.rows[0]) return res.status(404).json({ error: 'File not found' });

    const updates = [];
    const args = [];

    if (req.body.shareAccess !== undefined) {
      updates.push('share_access = ?');
      args.push(req.body.shareAccess === 'public' ? 'public' : 'restricted');
    }
    if (req.body.clearPassword) {
      updates.push('share_password_hash = NULL');
    } else if (typeof req.body.password === 'string' && req.body.password.trim()) {
      updates.push('share_password_hash = ?');
      args.push(await hashPassword(req.body.password.trim()));
    }
    if (req.body.expiresInHours !== undefined) {
      const hrs = Number(req.body.expiresInHours);
      if (!hrs || hrs <= 0) {
        updates.push('share_expires_at = NULL');
      } else {
        updates.push('share_expires_at = ?');
        args.push(new Date(Date.now() + hrs * 3600 * 1000).toISOString());
      }
    }

    if (updates.length > 0) {
      args.push(req.params.fileId, req.user.id);
      await db.execute({
        sql: `UPDATE files SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`,
        args,
      });
    }

    const updated = await db.execute({ sql: 'SELECT * FROM files WHERE id = ?', args: [req.params.fileId] });
    const f = updated.rows[0];
    res.json({
      ok: true,
      share_access: f.share_access,
      has_password: Boolean(f.share_password_hash),
      share_expires_at: f.share_expires_at || null,
    });
  } catch (err) {
    console.error('[Share] File access update error:', err);
    res.status(500).json({ error: 'Failed to update link access' });
  }
});

router.post('/:fileId/people', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const role = req.body.role === 'editor' ? 'editor' : 'viewer';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address' });
    }
    if (email === req.user.email.toLowerCase()) {
      return res.status(400).json({ error: 'You already own this file' });
    }

    const db = getDb();
    const fileRes = await db.execute({
      sql: 'SELECT id FROM files WHERE id = ? AND user_id = ?',
      args: [req.params.fileId, req.user.id],
    });
    if (!fileRes.rows[0]) return res.status(404).json({ error: 'File not found' });

    const existing = await db.execute({
      sql: 'SELECT id FROM file_shares WHERE file_id = ? AND LOWER(shared_with_email) = LOWER(?)',
      args: [req.params.fileId, email],
    });

    if (existing.rows[0]) {
      await db.execute({
        sql: 'UPDATE file_shares SET role = ? WHERE id = ?',
        args: [role, existing.rows[0].id],
      });
    } else {
      await db.execute({
        sql: 'INSERT INTO file_shares (id, file_id, owner_id, shared_with_email, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        args: [uuidv4(), req.params.fileId, req.user.id, email, role, new Date().toISOString()],
      });
    }

    const peopleRes = await db.execute({
      sql: 'SELECT * FROM file_shares WHERE file_id = ? ORDER BY created_at DESC',
      args: [req.params.fileId],
    });
    res.json({ ok: true, people: peopleRes.rows });
  } catch (err) {
    console.error('[Share] Add person error:', err);
    res.status(500).json({ error: 'Failed to share file' });
  }
});

router.delete('/:fileId/people/:shareId', async (req, res) => {
  try {
    const db = getDb();
    await db.execute({
      sql: 'DELETE FROM file_shares WHERE id = ? AND file_id = ? AND owner_id = ?',
      args: [req.params.shareId, req.params.fileId, req.user.id],
    });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Failed to remove access' });
  }
});

router.patch('/:fileId/requests/:reqId', async (req, res) => {
  try {
    const action = req.body.action === 'approve' ? 'approved' : 'denied';
    const db = getDb();
    const reqRes = await db.execute({
      sql: 'SELECT * FROM access_requests WHERE id = ? AND file_id = ? AND owner_id = ?',
      args: [req.params.reqId, req.params.fileId, req.user.id],
    });
    const accessReq = reqRes.rows[0];
    if (!accessReq) return res.status(404).json({ error: 'Request not found' });

    await db.execute({
      sql: 'UPDATE access_requests SET status = ? WHERE id = ?',
      args: [action, accessReq.id],
    });

    if (action === 'approved') {
      const existing = await db.execute({
        sql: 'SELECT id FROM file_shares WHERE file_id = ? AND LOWER(shared_with_email) = LOWER(?)',
        args: [accessReq.file_id, accessReq.requester_email],
      });
      if (!existing.rows[0]) {
        await db.execute({
          sql: 'INSERT INTO file_shares (id, file_id, owner_id, shared_with_email, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          args: [
            uuidv4(),
            accessReq.file_id,
            req.user.id,
            accessReq.requester_email,
            'viewer',
            new Date().toISOString(),
          ],
        });
      }
    }

    res.json({ ok: true, status: action });
  } catch (err) {
    console.error('[Share] Request decision error:', err);
    res.status(500).json({ error: 'Failed to process request' });
  }
});

module.exports = router;
module.exports.verifyShareUnlockToken = verifyShareUnlockToken;
module.exports.decodeShareUnlockToken = decodeShareUnlockToken;

const express = require('express');
const { getDb } = require('../db');
const { optionalAuth } = require('../middleware/auth');
const { streamFileResponse } = require('../telegram/stream');
const { verifyShareUnlockToken, decodeShareUnlockToken } = require('./share');

const router = express.Router();
router.use(optionalAuth);

async function authorizeFileAccess(req, file) {
  if (!file || file.is_trashed) return false;
  if (req.user && file.user_id === req.user.id) return true;

  // Check public file share token (+ expiry & password unlock token)
  const shareToken = req.query.shareToken ? String(req.query.shareToken) : null;
  if (shareToken && shareToken === file.share_token && file.share_access === 'public') {
    if (file.share_expires_at && new Date(file.share_expires_at).getTime() < Date.now()) {
      return false;
    }
    if (file.share_password_hash) {
      const unlockToken = req.query.unlock ? String(req.query.unlock) : '';
      return verifyShareUnlockToken(unlockToken, 'file', file.id);
    }
    return true;
  }

  // Check shared folder access token (supports nested subfolders under the shared root folder)
  const folderToken = req.query.folderToken ? String(req.query.folderToken) : null;
  if (folderToken && file.folder_id) {
    const sharedRootFolderId = decodeShareUnlockToken(folderToken, 'folder');
    if (sharedRootFolderId) {
      if (String(file.folder_id) === String(sharedRootFolderId)) {
        const db = getDb();
        const rootCheck = await db.execute({
          sql: 'SELECT is_trashed FROM folders WHERE id = ? AND user_id = ?',
          args: [sharedRootFolderId, file.user_id],
        });
        if (rootCheck.rows[0] && !rootCheck.rows[0].is_trashed) return true;
      } else {
        const db = getDb();
        let cursorId = file.folder_id;
        let guard = 0;
        while (cursorId && guard < 20) {
          guard += 1;
          const fRes = await db.execute({
            sql: 'SELECT id, parent_id, is_trashed FROM folders WHERE id = ? AND user_id = ?',
            args: [cursorId, file.user_id],
          });
          const row = fRes.rows[0];
          if (!row || row.is_trashed) break;
          if (String(row.id) === String(sharedRootFolderId)) {
            return true;
          }
          cursorId = row.parent_id;
        }
      }
    }
  }

  if (req.user) {
    const db = getDb();
    const shareRes = await db.execute({
      sql: 'SELECT id FROM file_shares WHERE file_id = ? AND LOWER(shared_with_email) = LOWER(?)',
      args: [file.id, req.user.email],
    });
    if (shareRes.rows[0]) return true;
  }

  return false;
}

router.get('/stream/:id', async (req, res) => {
  try {
    const db = getDb();
    const result = await db.execute({ sql: 'SELECT * FROM files WHERE id = ?', args: [req.params.id] });
    const file = result.rows[0];
    if (!(await authorizeFileAccess(req, file))) {
      return res.status(403).json({ error: 'Access denied' });
    }
    await streamFileResponse(req, res, file, { download: false });
  } catch (err) {
    console.error('[Route Stream] Error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Streaming failed' });
  }
});

async function handleDownloadRequest(req, res) {
  try {
    const db = getDb();
    const result = await db.execute({ sql: 'SELECT * FROM files WHERE id = ?', args: [req.params.id] });
    const file = result.rows[0];
    if (!(await authorizeFileAccess(req, file))) {
      return res.status(403).json({ error: 'Access denied' });
    }
    await streamFileResponse(req, res, file, { download: true });
  } catch (err) {
    console.error('[Route Download] Error:', err);
    if (!res.headersSent) res.status(500).json({ error: 'Download failed' });
  }
}

router.get('/download/:id', handleDownloadRequest);
router.get('/download/:id/:fileName', handleDownloadRequest);

module.exports = router;

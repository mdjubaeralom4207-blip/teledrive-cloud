const express = require('express');
const { getDb } = require('../db');
const { optionalAuth } = require('../middleware/auth');
const { streamFileResponse } = require('../telegram/stream');
const { verifyShareUnlockToken } = require('./share');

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

  // Check shared folder access token
  const folderToken = req.query.folderToken ? String(req.query.folderToken) : null;
  if (folderToken && file.folder_id && verifyShareUnlockToken(folderToken, 'folder', file.folder_id)) {
    return true;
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

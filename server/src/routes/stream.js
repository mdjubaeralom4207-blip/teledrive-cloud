const express = require('express');
const { getDb } = require('../db');
const { optionalAuth } = require('../middleware/auth');
const { streamFileResponse } = require('../telegram/stream');

const router = express.Router();
router.use(optionalAuth);

async function authorizeFileAccess(req, file) {
  if (!file || file.is_trashed) return false;
  if (req.user && file.user_id === req.user.id) return true;

  const shareToken = req.query.shareToken ? String(req.query.shareToken) : null;
  if (shareToken && shareToken === file.share_token && file.share_access === 'public') {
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

router.get('/download/:id', async (req, res) => {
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
});

module.exports = router;

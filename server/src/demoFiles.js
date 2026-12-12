const fs = require('fs');
const os = require('os');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { generateToken } = require('./crypto');

const DATA_UPLOADS_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), 'teledrive-demo')
  : path.resolve(__dirname, '../data/uploads');

const DEMO_SVG_CONTENT = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#060b19"/>
      <stop offset="100%" stop-color="#1e3a8a"/>
    </linearGradient>
  </defs>
  <rect width="960" height="540" fill="url(#bg)"/>
  <text x="480" y="230" fill="#ffffff" font-family="system-ui,sans-serif" font-size="42" font-weight="800" text-anchor="middle">TeleDrive Cloud Workspace</text>
  <text x="480" y="285" fill="#93c5fd" font-family="system-ui,sans-serif" font-size="22" text-anchor="middle">2GB Chunked Uploads • HTTP 206 Streaming • Instant Channel Imports</text>
</svg>`;

const DEMO_TXT_CONTENT =
  'Welcome to TeleDrive Cloud!\n\nConnect your Telegram account in Account Settings -> Telegram Integration to unlock unlimited 2GB MTProto uploads, 4K seekable video streaming, and instant t.me channel link importing.\n';

function ensureDemoFilesOnDisk(userId) {
  fs.mkdirSync(DATA_UPLOADS_DIR, { recursive: true });
  const safeId = String(userId || 'demo').replace(/[^a-zA-Z0-9_-]/g, '');

  const sampleSvgPath = path.join(DATA_UPLOADS_DIR, `demo-architecture-${safeId}.svg`);
  if (!fs.existsSync(sampleSvgPath)) {
    fs.writeFileSync(sampleSvgPath, DEMO_SVG_CONTENT, 'utf8');
  }

  const sampleTxtPath = path.join(DATA_UPLOADS_DIR, `demo-welcome-${safeId}.txt`);
  if (!fs.existsSync(sampleTxtPath)) {
    fs.writeFileSync(sampleTxtPath, DEMO_TXT_CONTENT, 'utf8');
  }

  return {
    sampleSvgPath,
    svgSize: fs.statSync(sampleSvgPath).size,
    sampleTxtPath,
    txtSize: fs.statSync(sampleTxtPath).size,
  };
}

async function ensureDemoFilesForUser(db, userId) {
  const { sampleSvgPath, svgSize, sampleTxtPath, txtSize } = ensureDemoFilesOnDisk(userId);
  const now = new Date().toISOString();

  const samples = [
    {
      name: 'TeleDrive_Architecture_Preview.svg',
      mimeType: 'image/svg+xml',
      size: svgSize,
      localPath: sampleSvgPath,
      isStarred: 1,
      shareAccess: 'public',
    },
    {
      name: 'Getting_Started_Guide.txt',
      mimeType: 'text/plain',
      size: txtSize,
      localPath: sampleTxtPath,
      isStarred: 0,
      shareAccess: 'restricted',
    },
  ];

  for (const s of samples) {
    const existingRes = await db.execute({
      sql: "SELECT id, local_path, size FROM files WHERE user_id = ? AND name = ? AND storage_type = 'local' AND is_trashed = 0 LIMIT 1",
      args: [userId, s.name],
    });
    const row = existingRes.rows[0];
    if (!row) {
      await db.execute({
        sql: `INSERT INTO files (id, user_id, folder_id, name, mime_type, size, duration, storage_type, local_path, is_imported, is_starred, is_trashed, share_token, share_access, created_at)
              VALUES (?, ?, NULL, ?, ?, ?, 0, 'local', ?, 0, ?, 0, ?, ?, ?)`,
        args: [
          uuidv4(),
          userId,
          s.name,
          s.mimeType,
          s.size,
          s.localPath,
          s.isStarred,
          generateToken(12),
          s.shareAccess,
          now,
        ],
      });
    } else if (row.local_path !== s.localPath || Number(row.size) !== s.size) {
      await db.execute({
        sql: 'UPDATE files SET local_path = ?, size = ? WHERE id = ?',
        args: [s.localPath, s.size, row.id],
      });
    }
  }
}

module.exports = { ensureDemoFilesOnDisk, ensureDemoFilesForUser };

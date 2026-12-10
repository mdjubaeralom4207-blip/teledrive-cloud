const fs = require('fs');
const path = require('path');
const { createClient } = require('@libsql/client');
const { v4: uuidv4 } = require('uuid');
const { TURSO_DATABASE_URL, TURSO_AUTH_TOKEN } = require('./config');

let client;

function getDb() {
  if (client) return client;
  if (TURSO_DATABASE_URL) {
    client = createClient({
      url: TURSO_DATABASE_URL,
      authToken: TURSO_AUTH_TOKEN || undefined,
    });
  } else {
    const dataDir = path.resolve(__dirname, '../data');
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'teledrive.db');
    client = createClient({ url: `file:${dbPath}` });
  }
  return client;
}

async function initDb() {
  const db = getDb();
  const statements = [
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      email_verified INTEGER DEFAULT 0,
      verify_token TEXT,
      verify_expires_at TEXT,
      totp_secret TEXT,
      totp_enabled INTEGER DEFAULT 0,
      tg_session_enc TEXT,
      tg_username TEXT,
      tg_phone TEXT,
      tg_connected_at TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      parent_id TEXT,
      name TEXT NOT NULL,
      color TEXT DEFAULT '#2563eb',
      is_starred INTEGER DEFAULT 0,
      is_trashed INTEGER DEFAULT 0,
      trashed_at TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      folder_id TEXT,
      name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size INTEGER NOT NULL,
      duration INTEGER DEFAULT 0,
      storage_type TEXT NOT NULL,
      tg_chat_id TEXT,
      tg_message_id INTEGER,
      tg_channel_username TEXT,
      local_path TEXT,
      is_imported INTEGER DEFAULT 0,
      is_starred INTEGER DEFAULT 0,
      is_trashed INTEGER DEFAULT 0,
      trashed_at TEXT,
      share_token TEXT UNIQUE NOT NULL,
      share_access TEXT DEFAULT 'restricted',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS file_shares (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      shared_with_email TEXT NOT NULL,
      role TEXT DEFAULT 'viewer',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS access_requests (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      requester_email TEXT NOT NULL,
      requester_name TEXT,
      status TEXT DEFAULT 'pending',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_folders_user ON folders(user_id, parent_id, is_trashed)`,
    `CREATE INDEX IF NOT EXISTS idx_files_user ON files(user_id, folder_id, is_trashed)`,
    `CREATE INDEX IF NOT EXISTS idx_files_share_token ON files(share_token)`,
    `CREATE INDEX IF NOT EXISTS idx_file_shares_email ON file_shares(shared_with_email)`,
  ];

  for (const sql of statements) {
    await db.execute(sql);
  }

  // Idempotent column & index migrations
  const migrations = [
    "ALTER TABLE users ADD COLUMN tg_storage_chat_id TEXT DEFAULT 'me'",
    "ALTER TABLE users ADD COLUMN tg_storage_chat_title TEXT DEFAULT 'Saved Messages'",
    'ALTER TABLE files ADD COLUMN thumbnail TEXT',
    'ALTER TABLE files ADD COLUMN share_password_hash TEXT',
    'ALTER TABLE files ADD COLUMN share_expires_at TEXT',
    'ALTER TABLE folders ADD COLUMN share_token TEXT',
    "ALTER TABLE folders ADD COLUMN share_access TEXT DEFAULT 'restricted'",
    'ALTER TABLE folders ADD COLUMN share_password_hash TEXT',
    'ALTER TABLE folders ADD COLUMN share_expires_at TEXT',
    'CREATE INDEX IF NOT EXISTS idx_folders_share_token ON folders(share_token)',
    'ALTER TABLE users ADD COLUMN reset_token_hash TEXT',
    'ALTER TABLE users ADD COLUMN reset_expires_at TEXT',
    'CREATE INDEX IF NOT EXISTS idx_users_reset_token_hash ON users(reset_token_hash)',
  ];
  for (const m of migrations) {
    try {
      await db.execute(m);
    } catch (err) {
      const msg = String(err?.message || '').toLowerCase();
      if (!msg.includes('duplicate column') && !msg.includes('already exists')) {
        throw err;
      }
    }
  }
  return db;
}

async function seedStarterFolders(userId) {
  const db = getDb();
  const existing = await db.execute({
    sql: 'SELECT COUNT(*) AS cnt FROM folders WHERE user_id = ?',
    args: [userId],
  });
  if (Number(existing.rows[0]?.cnt || 0) > 0) return;

  const now = new Date().toISOString();
  const starter = [
    { name: 'Documents', color: '#2563eb' },
    { name: 'Media & Photos', color: '#8b5cf6' },
    { name: 'Telegram Channel Imports', color: '#06b6d4' },
  ];

  for (const f of starter) {
    await db.execute({
      sql: 'INSERT INTO folders (id, user_id, parent_id, name, color, is_starred, is_trashed, created_at) VALUES (?, ?, NULL, ?, ?, 0, 0, ?)',
      args: [uuidv4(), userId, f.name, f.color, now],
    });
  }
}

module.exports = { getDb, initDb, seedStarterFolders };

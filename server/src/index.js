const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const { PORT } = require('./config');
const { initDb, getDb } = require('./db');

const authRoutes = require('./routes/auth');
const folderRoutes = require('./routes/folders');
const fileRoutes = require('./routes/files');
const streamRoutes = require('./routes/stream');
const shareRoutes = require('./routes/share');
const accountRoutes = require('./routes/account');

const app = express();

app.set('trust proxy', 1);
app.use(
  cors({
    origin: (origin, cb) => cb(null, true),
    credentials: true,
  })
);
app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', async (req, res) => {
  try {
    const db = getDb();
    await db.execute('SELECT 1');
    res.json({ ok: true, db: 'connected', service: 'TeleDrive Cloud' });
  } catch (err) {
    res.status(500).json({ ok: false, db: 'error', error: err.message });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/folders', folderRoutes);
app.use('/api/files', fileRoutes);
app.use('/api', streamRoutes);
app.use('/api/share', shareRoutes);
app.use('/api/account', accountRoutes);

// Serve built React frontend in production / unified mode
const clientDist = path.resolve(__dirname, '../../client/dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

async function start() {
  try {
    await initDb();
    console.log('[DB] Database initialized successfully');
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`[TeleDrive] Server running at http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('[Startup] Fatal error:', err);
    process.exit(1);
  }
}

start();

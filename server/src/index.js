const { PORT } = require('./config');
const { app, ensureDbReady } = require('./app');

async function start() {
  try {
    await ensureDbReady();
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

const { app, ensureDbReady } = require('../server/src/app');

module.exports = async (req, res) => {
  try {
    await ensureDbReady();
    return app(req, res);
  } catch (err) {
    console.error('[Vercel API] Init error:', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Server initialization failed' }));
  }
};

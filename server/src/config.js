const path = require('path');
const crypto = require('crypto');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const TELEGRAM_API_ID = parseInt(process.env.TELEGRAM_API_ID || '0', 10);
const TELEGRAM_API_HASH = (process.env.TELEGRAM_API_HASH || '').trim();
const TELEGRAM_CHANNEL_ID = (process.env.TELEGRAM_CHANNEL_ID || '').trim();
const TELEGRAM_OWNER_ID = (process.env.TELEGRAM_OWNER_ID || '').trim();

const BREVO_API_KEY = (process.env.BREVO_API_KEY || '').trim();
const BREVO_SENDER_EMAIL = (process.env.BREVO_SENDER_EMAIL || '').trim();

const TURSO_DATABASE_URL = (process.env.TURSO_DATABASE_URL || '').trim();
const TURSO_AUTH_TOKEN = (process.env.TURSO_AUTH_TOKEN || '').trim();

const PORT = parseInt(process.env.PORT || '7860', 10);
const APP_URL = (process.env.APP_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const NODE_ENV = process.env.NODE_ENV || 'development';

const derivedSeed = `${TELEGRAM_API_HASH}:${TURSO_AUTH_TOKEN || 'local-dev-key'}`;
const JWT_SECRET =
  (process.env.JWT_SECRET && process.env.JWT_SECRET.trim()) ||
  crypto.createHash('sha256').update(`jwt:${derivedSeed}`).digest('hex');

const SESSION_ENC_KEY =
  process.env.SESSION_ENC_KEY && process.env.SESSION_ENC_KEY.trim().length >= 32
    ? crypto.createHash('sha256').update(process.env.SESSION_ENC_KEY.trim()).digest()
    : crypto.createHash('sha256').update(`enc:${derivedSeed}`).digest();

module.exports = {
  PORT,
  APP_URL,
  NODE_ENV,
  TELEGRAM_API_ID,
  TELEGRAM_API_HASH,
  TELEGRAM_CHANNEL_ID,
  TELEGRAM_OWNER_ID,
  BREVO_API_KEY,
  BREVO_SENDER_EMAIL,
  TURSO_DATABASE_URL,
  TURSO_AUTH_TOKEN,
  JWT_SECRET,
  SESSION_ENC_KEY,
};

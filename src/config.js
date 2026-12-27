const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const env = process.env;
const ROOT = path.join(__dirname, '..');
const PORT = Number(env.PORT || 3000);
const DATA_DIR = path.resolve(env.DATA_DIR || path.join(ROOT, 'data'));
const APP_URL = String(env.APP_URL || `http://localhost:${PORT}`).trim().replace(/\/+$/, '');

// Kunci sesi sekaligus kunci enkripsi API key yang tersimpan. Diambil dari .env, atau dibuat sekali lalu disimpan di DATA_DIR.
// Bila kunci ini hilang/berubah: semua orang harus login ulang, dan API key AI, koneksi Google, serta 2FA harus diatur ulang.
function sessionSecret() {
  const v = String(env.SESSION_SECRET || '').trim();
  if (v) {
    if (v.length < 32) throw new Error('SESSION_SECRET di .env terlalu pendek (minimal 32 karakter). Kosongkan agar dibuat otomatis.');
    return v;
  }
  const file = path.join(DATA_DIR, 'session.secret');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  try { fs.writeFileSync(file, crypto.randomBytes(48).toString('base64url'), { mode: 0o600, flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const s = fs.readFileSync(file, 'utf8').trim();
  if (s.length < 32) throw new Error(`${file} rusak (terlalu pendek)`);
  return s;
}

// "+07:00", "-3", "5:30" -> { text: '+07:00', ms }
function utcOffset(raw) {
  const m = String(raw || '+07:00').trim().match(/^([+-]?)(\d{1,2})(?::?([0-5]\d))?$/);
  if (!m || Number(m[2]) > 14) throw new Error('UTC_OFFSET di .env tidak valid. Contoh: +07:00');
  const sign = m[1] === '-' ? -1 : 1;
  const h = Number(m[2]); const min = Number(m[3] || 0);
  return { text: (sign < 0 ? '-' : '+') + String(h).padStart(2, '0') + ':' + String(min).padStart(2, '0'), ms: sign * (h * 60 + min) * 60000 };
}
const TZ = utcOffset(env.UTC_OFFSET);

module.exports = {
  VERSI: require('../package.json').version,
  APP_NAME: env.APP_NAME || 'SendWA',
  // AGPL-3.0 pasal 13: pengguna harus bisa memperoleh kode sumber versi yang berjalan. Ganti SOURCE_URL bila Anda memodifikasi aplikasi.
  SOURCE_URL: String(env.SOURCE_URL || require('../package.json').homepage || '').trim(),
  PORT,
  APP_URL,
  DATA_DIR,
  DEFAULT_LANG: String(env.DEFAULT_LANG || 'en').trim().toLowerCase(),
  COUNTRY_CODE: String(env.COUNTRY_CODE || '62').replace(/\D/g, '') || '62',
  UTC_OFFSET: TZ.text,
  UTC_OFFSET_MS: TZ.ms,
  // jumlah reverse proxy di depan aplikasi (Nginx = 1). Isi 0 bila port aplikasi dibuka langsung ke internet.
  TRUST_PROXY: env.TRUST_PROXY === undefined || env.TRUST_PROXY === '' ? 1 : Math.max(0, Number(env.TRUST_PROXY) || 0),
  GOOGLE_CLIENT_ID: String(env.GOOGLE_CLIENT_ID || '').trim(),
  GOOGLE_CLIENT_SECRET: String(env.GOOGLE_CLIENT_SECRET || '').trim(),
  GOOGLE_API_KEY: String(env.GOOGLE_API_KEY || '').trim(),
  GOOGLE_PROJECT_NUMBER: String(env.GOOGLE_PROJECT_NUMBER || '').trim(),
  SECURE_COOKIE: APP_URL.startsWith('https://'),
  SESSION_SECRET: sessionSecret(),
  DB: {
    host: env.DB_HOST || '127.0.0.1',
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || 'sendwa',
    password: env.DB_PASS || '',
    database: env.DB_NAME || 'sendwa',
  },
  WA_LOG_LEVEL: env.WA_LOG_LEVEL || 'silent',
  MAX_QR: 5,               // QR berganti ±20 dtk; setelah 5x tanpa scan sesi dihentikan
  MAX_UPLOAD_MB: Math.min(100, Math.max(1, Number(env.MAX_UPLOAD_MB) || 16)),
  PUBLIC_DIR: path.join(ROOT, 'public'),
};

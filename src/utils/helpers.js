const crypto = require('crypto');

const uuid = () => crypto.randomUUID();
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const randomToken = (n = 24) => crypto.randomBytes(n).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 0812xxx -> 62812xxx (kode negara dari COUNTRY_CODE). Khusus Indonesia, 812xxx tanpa 0 juga dikenali.
function normalizePhone(p) {
  const cc = require('../config').COUNTRY_CODE;
  let d = String(p || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = cc + d.slice(1);
  else if (cc === '62' && d.startsWith('8')) d = '62' + d;
  return d;
}

// Nomor -> JID pribadi. JID lengkap (@g.us, @lid, @s.whatsapp.net) dipakai apa adanya.
function toJid(to) {
  const s = String(to || '').trim();
  if (!s) return null;
  if (/@(s\.whatsapp\.net|g\.us|lid)$/.test(s)) return s;
  const d = normalizePhone(s);
  if (d.length < 9 || d.length > 15) return null;
  return d + '@s.whatsapp.net';
}

const jidToPhone = (jid) => String(jid || '').split('@')[0].split(':')[0];
const isGroup = (jid) => String(jid || '').endsWith('@g.us');
const isPhoneJid = (jid) => String(jid || '').endsWith('@s.whatsapp.net');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const httpError = (status, message) => new HttpError(status, message);

// Bungkus handler async agar error diteruskan ke error handler Express
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Pembatas sederhana per IP / per key (in-memory)
function rateLimit({ windowMs, max, key = (req) => req.ip }) {
  const hits = new Map();
  setInterval(() => hits.clear(), windowMs).unref();
  return (req, res, next) => {
    const k = key(req);
    const n = (hits.get(k) || 0) + 1;
    hits.set(k, n);
    if (n > max) return res.status(429).json({ ok: false, error: require('../i18n').translate(req.lang, 'Terlalu banyak permintaan, coba lagi sebentar lagi.') });
    next();
  };
}

// Tolak webhook ke alamat lokal / jaringan privat
function isSafeWebhookUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (!['http:', 'https:'].includes(u.protocol)) return false;
  if (process.env.ALLOW_PRIVATE_URLS === '1') return true; // n8n atau sistem lain di server / jaringan sendiri
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost') || h === '::1' || h === '[::1]') return false;
  if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.)/.test(h)) return false;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false;
  return true;
}

// URL media yang boleh dipakai server untuk mengirim file: http(s) ke alamat publik, atau berkas unggahan milik sendiri.
// Menolak path lokal / file: / alamat jaringan internal (mencegah pembacaan berkas server dan SSRF).
function isSafeMediaUrl(raw, ownBases = []) {
  const s = String(raw || '').trim();
  if (!s || s.length > 500) return false;
  if (!/^https?:\/\//i.test(s)) return false;
  if (s.includes('..') && ownBases.some((b) => b && s.startsWith(b + '/uploads/'))) return false;
  if (ownBases.some((b) => b && s.startsWith(b + '/uploads/'))) return true;
  return isSafeWebhookUrl(s);
}

module.exports = {
  uuid, sha256, randomToken, sleep, normalizePhone, toJid, jidToPhone, isGroup, isPhoneJid,
  HttpError, httpError, ah, rateLimit, isSafeWebhookUrl, isSafeMediaUrl,
};

// Google Authenticator / TOTP (RFC 6238) tanpa dependensi tambahan.
const crypto = require('crypto');
const cfg = require('../config');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;

function b32encode(buf) {
  let bits = '', out = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}
function b32decode(str) {
  let bits = '';
  for (const c of String(str).replace(/=+$/, '').toUpperCase()) {
    const v = B32.indexOf(c);
    if (v < 0) continue;
    bits += v.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

const generateSecret = () => b32encode(crypto.randomBytes(20));

function hotp(secret, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', b32decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, '0');
}

// Mengembalikan nomor langkah waktu yang cocok (toleransi +-1 langkah), atau null.
// lastStep mencegah kode yang sama dipakai dua kali.
function verify(secret, code, lastStep = 0) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const now = Math.floor(Date.now() / 1000 / STEP);
  for (const d of [0, -1, 1]) {
    const step = now + d;
    if (step <= Number(lastStep)) continue;
    const expect = hotp(secret, step);
    if (crypto.timingSafeEqual(Buffer.from(expect), Buffer.from(c))) return step;
  }
  return null;
}

const otpauth = (secret, email) => {
  const issuer = cfg.APP_NAME;
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP}`;
};

// Secret disimpan terenkripsi (AES-256-GCM, kunci turunan SESSION_SECRET)
const key = () => crypto.createHash('sha256').update('totp:' + cfg.SESSION_SECRET).digest();
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
function decrypt(blob) {
  const [iv, tag, enc] = String(blob).split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

// Kode pemulihan: 10 karakter heksa, tampil sebagai XXXXX-XXXXX
const newRecoveryCode = () => { const h = crypto.randomBytes(5).toString('hex').toUpperCase(); return h.slice(0, 5) + '-' + h.slice(5); };
const normRecovery = (s) => String(s || '').toUpperCase().replace(/[^0-9A-F]/g, '');
const hashRecovery = (s) => crypto.createHash('sha256').update(normRecovery(s)).digest('hex');

module.exports = { generateSecret, verify, otpauth, encrypt, decrypt, newRecoveryCode, hashRecovery, normRecovery, hotp };

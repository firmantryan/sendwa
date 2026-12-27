// Media keluar: berkas unggahan sendiri dibaca dari disk; URL luar diunduh lewat jalur aman (anti-SSRF, dibatasi ukuran).
const cfg = require('../config');
const { resolveMedia } = require('./upload');
const { safeRequest } = require('./safeUrl');

async function media(url) {
  const r = resolveMedia(url);
  if (!r.url || !/^https?:\/\//i.test(r.url)) return r;
  const res = await safeRequest(r.url, { timeoutMs: 30000, maxBytes: cfg.MAX_UPLOAD_MB * 1024 * 1024, maxRedirects: 3, headers: { 'User-Agent': `${cfg.APP_NAME}/1.0` } });
  if (!res.ok) throw new Error('Gagal mengunduh media (HTTP ' + res.status + ')');
  return res.body;
}

module.exports = { media };

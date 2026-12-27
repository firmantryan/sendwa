const fs = require('fs');
const path = require('path');
const multer = require('multer');
const cfg = require('../config');
const { uuid } = require('./helpers');

const UPLOAD_DIR = path.join(cfg.PUBLIC_DIR, 'uploads');
const SAFE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'mp4', '3gp', 'mov', 'mp3', 'm4a', 'ogg', 'opus', 'aac', 'amr', 'wav',
  'pdf', 'zip', 'rar', '7z', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv']);
const MIME_OK = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|3gpp|quicktime)|audio\/.+|application\/.+|text\/(plain|csv))$/;

// Header untuk /uploads: jenis di luar daftar aman (termasuk berkas lama) selalu diunduh, tidak pernah dibuka sebagai halaman
function uploadHeaders(res, file) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (SAFE_EXT.has(path.extname(file).slice(1).toLowerCase())) return;
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', 'attachment');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
}

const storage = multer.diskStorage({
  destination(req, file, cb) {
    const dir = path.join(UPLOAD_DIR, 'out', new Date().toISOString().slice(0, 7));
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename(req, file, cb) {
    let ext = path.extname(file.originalname || '').toLowerCase().replace('.', '');
    if (!SAFE_EXT.has(ext)) ext = 'bin';
    cb(null, `${uuid()}.${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: cfg.MAX_UPLOAD_MB * 1024 * 1024 },
  fileFilter(req, file, cb) {
    if (MIME_OK.test(file.mimetype) && !/html|javascript|xml/.test(file.mimetype)) return cb(null, true);
    const e = new Error('Tipe file tidak didukung');
    e.status = 422;
    cb(e);
  },
});

function publicUrl(filePath) {
  const rel = path.relative(UPLOAD_DIR, filePath).split(path.sep).join('/');
  return `${cfg.APP_URL}/uploads/${rel}`;
}

// URL upload milik sendiri -> path lokal (tanpa download ulang); URL luar dipakai apa adanya
function resolveMedia(url) {
  for (const base of [cfg.APP_URL]) {
    if (url && url.startsWith(base + '/uploads/')) {
      const rel = decodeURIComponent(url.slice(base.length + '/uploads/'.length).split('?')[0]);
      const p = path.normalize(path.join(UPLOAD_DIR, rel));
      if (p.startsWith(UPLOAD_DIR + path.sep) && fs.existsSync(p)) return { url: p };
    }
  }
  return { url };
}

// Simpan file dari base64 (dipakai node n8n). Aturan tipe & ukuran sama dengan upload biasa.
function saveBase64({ filename, mimetype, data }) {
  const mime = String(mimetype || 'application/octet-stream').toLowerCase();
  if (!MIME_OK.test(mime) || /html|javascript|xml/.test(mime)) { const e = new Error('Tipe file tidak didukung'); e.status = 422; throw e; }
  const buf = Buffer.from(String(data || ''), 'base64');
  if (!buf.length) { const e = new Error('Data file kosong'); e.status = 422; throw e; }
  if (buf.length > cfg.MAX_UPLOAD_MB * 1024 * 1024) { const e = new Error(`Ukuran file maksimal ${cfg.MAX_UPLOAD_MB} MB`); e.status = 413; throw e; }
  let ext = path.extname(String(filename || '')).toLowerCase().replace('.', '');
  if (!SAFE_EXT.has(ext)) ext = 'bin';
  const dir = path.join(UPLOAD_DIR, 'out', new Date().toISOString().slice(0, 7));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${uuid()}.${ext}`);
  fs.writeFileSync(file, buf);
  return { path: file, size: buf.length, mimetype: mime, filename: String(filename || path.basename(file)).slice(0, 200) };
}

module.exports = { upload, publicUrl, resolveMedia, saveBase64, UPLOAD_DIR, SAFE_EXT, uploadHeaders };

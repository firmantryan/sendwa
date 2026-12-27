// Instalasi pertama: membuat satu akun admin. Dilindungi kode setup yang hanya terlihat oleh pemilik server.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const cfg = require('../config');
const { pool, one } = require('../db');
const { uuid, httpError } = require('../utils/helpers');

const CODE_FILE = path.join(cfg.DATA_DIR, 'setup-code.txt');
let finished = false;

async function done() {
  if (finished) return true;
  finished = !!(await one("SELECT id FROM users WHERE role='admin' LIMIT 1"));
  return finished;
}

function readCode() {
  try { return fs.readFileSync(CODE_FILE, 'utf8').trim(); } catch { return ''; }
}

// Dipanggil saat start: bila belum ada admin, siapkan kode setup dan tampilkan di log
async function announce() {
  if (await done()) { fs.rmSync(CODE_FILE, { force: true }); return null; }
  let code = readCode();
  if (code.length < 8) {
    code = crypto.randomBytes(5).toString('hex').toUpperCase();
    fs.mkdirSync(cfg.DATA_DIR, { recursive: true });
    fs.writeFileSync(CODE_FILE, code + '\n', { mode: 0o600 });
  }
  return code;
}

function checkCode(input) {
  const code = readCode();
  if (!code) return false;
  const h = (s) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(code), h(String(input || '').trim().toUpperCase()));
}

async function createAdmin({ name, email, password }) {
  const hash = await bcrypt.hash(password, 10);
  const id = uuid();
  const conn = await pool.getConnection();
  try {
    // kunci supaya dua permintaan bersamaan tidak membuat dua admin
    const [[l]] = await conn.query("SELECT GET_LOCK(CONCAT(DATABASE(), ':setup'), 10) AS ok");
    if (!l.ok) throw httpError(503, 'Setup sedang diproses, coba lagi');
    try {
      const [rows] = await conn.query("SELECT id FROM users WHERE role='admin' LIMIT 1");
      if (rows.length) throw httpError(409, 'Aplikasi sudah disiapkan. Silakan masuk.');
      await conn.query("INSERT INTO users (id, name, email, password_hash, role, status) VALUES (?,?,?,?,'admin','active')", [id, name, email, hash]);
    } finally { await conn.query("SELECT RELEASE_LOCK(CONCAT(DATABASE(), ':setup'))"); }
  } finally { conn.release(); }
  finished = true;
  fs.rmSync(CODE_FILE, { force: true });
  return id;
}

module.exports = { done, announce, checkCode, createAdmin, CODE_FILE_LABEL: 'data/setup-code.txt' };

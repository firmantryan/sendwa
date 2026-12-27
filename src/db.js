const mysql = require('mysql2/promise');
const cfg = require('./config');

const pool = mysql.createPool({
  ...cfg.DB,
  waitForConnections: true,
  connectionLimit: 15,
  dateStrings: true,
  charset: 'utf8mb4',
});

// Semua waktu disimpan dan dibaca dalam satu zona waktu (UTC_OFFSET, bawaan +07:00)
pool.pool.on('connection', (conn) => conn.query('SET time_zone = ?', [cfg.UTC_OFFSET]));

async function q(sql, params = []) {
  const [rows] = await pool.query(sql, params);
  return rows;
}

async function one(sql, params = []) {
  const rows = await q(sql, params);
  return rows[0] || null;
}

module.exports = { pool, q, one };

// Menyiapkan database saat aplikasi start: membuat tabel yang belum ada, lalu menjalankan migrasi versi berikutnya.
// Aman dijalankan berulang kali.
const fs = require('fs');
const path = require('path');
const { pool, q } = require('./db');

const SCHEMA = path.join(__dirname, '..', 'database', 'schema.sql');

// Migrasi setelah rilis 1.0.0. Tambahkan di akhir, jangan mengubah yang sudah dirilis, dan perbarui juga database/schema.sql.
// Setiap langkah harus aman bila tabel/kolomnya sudah ada (instalasi baru langsung memakai schema.sql terbaru).
// Contoh: { id: '1.1.0-nama', up: async (q) => { await q('ALTER TABLE ...'); } }
const hasCol = async (run, t, c) => (await run('SHOW COLUMNS FROM `' + t + '` LIKE ?', [c])).length > 0;
const MIGRATIONS = [
  { id: '1.1.0-bot-canvas', up: async (run) => {
    // enum lama -> varchar supaya tipe kotak baru tidak perlu mengubah tabel lagi
    await run("ALTER TABLE bot_nodes MODIFY node_type varchar(20) NOT NULL, MODIFY msg_type varchar(20) NOT NULL DEFAULT 'text', MODIFY switch_field varchar(60) NOT NULL DEFAULT 'pesan'");
    await run("ALTER TABLE bot_edges MODIFY match_type varchar(20) NOT NULL DEFAULT 'any'");
    await run("ALTER TABLE bot_node_conditions MODIFY field varchar(60) NOT NULL DEFAULT 'pesan'");
    const cols = [
      ['media_filename', 'varchar(255) DEFAULT NULL'], ['input_type', "varchar(20) NOT NULL DEFAULT 'text'"], ['var_name', 'varchar(40) DEFAULT NULL'],
      ['var_value', 'varchar(1000) DEFAULT NULL'], ['error_text', 'varchar(500) DEFAULT NULL'], ['max_try', 'int(11) NOT NULL DEFAULT 3'],
      ['timeout_minutes', 'int(11) NOT NULL DEFAULT 0'], ['delay_seconds', 'int(11) NOT NULL DEFAULT 3'], ['label_name', 'varchar(40) DEFAULT NULL'],
      ['label_op', "varchar(10) NOT NULL DEFAULT 'add'"], ['form_name', 'varchar(60) DEFAULT NULL'], ['color', "varchar(10) NOT NULL DEFAULT 'yellow'"],
    ];
    for (const [c, def] of cols) if (!(await hasCol(run, 'bot_nodes', c))) await run(`ALTER TABLE bot_nodes ADD COLUMN ${c} ${def}`);
    if (!(await hasCol(run, 'bot_contacts', 'timeout_at'))) await run('ALTER TABLE bot_contacts ADD COLUMN timeout_at datetime DEFAULT NULL, ADD COLUMN timeout_count int(11) NOT NULL DEFAULT 0, ADD KEY idx_botcontact_timeout (timeout_at)');
  } },
  { id: '1.1.0-contacts', up: async (run) => {
    // isi menu Kontak dari percakapan yang sudah ada
    await run(`INSERT IGNORE INTO contacts (id, user_id, contact_key, name, last_message_at)
      SELECT UUID(), t.user_id, t.k, t.nm, t.la FROM (SELECT user_id, COALESCE(remote_phone, remote_jid) AS k, MAX(LEFT(sender_name, 100)) AS nm, MAX(created_at) AS la
        FROM messages WHERE direction='in' AND remote_jid NOT LIKE '%@g.us' GROUP BY user_id, COALESCE(remote_phone, remote_jid)) t`);
  } },
];

const statements = () => fs.readFileSync(SCHEMA, 'utf8').replace(/^--.*$/gm, '').split(/;\s*(?:\r?\n|$)/).map((s) => s.trim()).filter(Boolean);
const requiredTables = () => statements().map((s) => (s.match(/^CREATE TABLE IF NOT EXISTS (\w+)/i) || [])[1]).filter(Boolean);

// Dipakai /healthz dan log saat start
async function check() {
  const out = { db: false, missing_tables: [], error: null };
  try {
    const have = new Set((await q('SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()')).map((r) => String(r.t).toLowerCase()));
    out.db = true;
    out.missing_tables = requiredTables().filter((t) => !have.has(t));
  } catch (e) {
    out.error = e.code || e.message;
  }
  return out;
}

async function run() {
  const conn = await pool.getConnection();
  try {
    const [[l]] = await conn.query("SELECT GET_LOCK(CONCAT(DATABASE(), ':migrate'), 60) AS ok");
    if (!l.ok) throw new Error('Migrasi database sedang dijalankan proses lain');
    const run1 = async (sql, params) => (await conn.query(sql, params))[0];
    try {
      for (const s of statements()) await run1(s);
      const applied = new Set((await run1('SELECT id FROM schema_migrations')).map((r) => r.id));
      for (const m of MIGRATIONS) {
        if (applied.has(m.id)) continue;
        await m.up(run1);
        await run1('INSERT INTO schema_migrations (id) VALUES (?)', [m.id]);
        console.log('[migrate] ' + m.id);
      }
    } finally { await conn.query("SELECT RELEASE_LOCK(CONCAT(DATABASE(), ':migrate'))"); }
  } finally { conn.release(); }
}

module.exports = { run, check, statements, requiredTables };

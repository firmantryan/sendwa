// Kontak: data pelanggan yang dipakai bersama oleh bot, menu Kontak, dan broadcast. Berlaku untuk semua device milik akun.
const { q, one } = require('../db');
const { uuid, httpError, normalizePhone } = require('../utils/helpers');
const F = require('./botFields');

const LABEL_COLORS = ['green', 'blue', 'orange', 'pink', 'violet', 'gray'];
const cut = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const isPhone = (k) => /^\d{8,15}$/.test(String(k || ''));
const MAX_FIELDS = 60;

async function touch(userId, key, name, incoming) {
  await q(`INSERT INTO contacts (id, user_id, contact_key, name, last_message_at) VALUES (?,?,?,?,${incoming ? 'NOW()' : 'NULL'})
    ON DUPLICATE KEY UPDATE name=COALESCE(name, VALUES(name))${incoming ? ', last_message_at=NOW()' : ''}`, [uuid(), userId, String(key).slice(0, 100), cut(name, 100) || null]);
  return one('SELECT * FROM contacts WHERE user_id=? AND contact_key=?', [userId, key]);
}
const own = async (userId, id) => {
  const c = await one('SELECT * FROM contacts WHERE id=? AND user_id=?', [id, userId]);
  if (!c) throw httpError(404, 'Kontak tidak ditemukan');
  return c;
};

async function fieldsOf(contactId) {
  const rows = await q('SELECT field_key, field_value FROM contact_fields WHERE contact_id=? ORDER BY field_key', [contactId]);
  return Object.fromEntries(rows.map((r) => [r.field_key, r.field_value || '']));
}
const labelsOf = (contactId) => q('SELECT l.id, l.name, l.color FROM contact_labels cl JOIN labels l ON l.id=cl.label_id WHERE cl.contact_id=? ORDER BY l.name', [contactId]);

async function setField(contactId, key, value) {
  if (!F.VAR_RE.test(key) || F.SYSTEM_VARS.includes(key)) return;
  const v = cut(value, 1000);
  if (!v) return q('DELETE FROM contact_fields WHERE contact_id=? AND field_key=?', [contactId, key]);
  const have = await one('SELECT COUNT(*) AS n, SUM(field_key=?) AS mine FROM contact_fields WHERE contact_id=?', [key, contactId]);
  if (Number(have.n) >= MAX_FIELDS && !Number(have.mine)) return;
  await q('INSERT INTO contact_fields (id, contact_id, field_key, field_value) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE field_value=VALUES(field_value)', [uuid(), contactId, key, v]);
}

async function ensureLabel(userId, name, color) {
  const nm = cut(name, 40);
  if (!nm) throw httpError(422, 'Nama label wajib diisi');
  const n = await one('SELECT COUNT(*) AS n FROM labels WHERE user_id=?', [userId]);
  const old = await one('SELECT * FROM labels WHERE user_id=? AND name=?', [userId, nm]);
  if (old) return old;
  if (Number(n.n) >= 200) throw httpError(422, 'Maksimal 200 label');
  await q('INSERT IGNORE INTO labels (id, user_id, name, color) VALUES (?,?,?,?)', [uuid(), userId, nm, LABEL_COLORS.includes(color) ? color : LABEL_COLORS[Number(n.n) % 5]]);
  return one('SELECT * FROM labels WHERE user_id=? AND name=?', [userId, nm]);
}
async function setLabel(userId, contactId, name, on) {
  if (on) {
    const l = await ensureLabel(userId, name);
    await q('INSERT IGNORE INTO contact_labels (contact_id, label_id) VALUES (?,?)', [contactId, l.id]);
  } else {
    await q('DELETE cl FROM contact_labels cl JOIN labels l ON l.id=cl.label_id WHERE cl.contact_id=? AND l.user_id=? AND l.name=?', [contactId, userId, cut(name, 40)]);
  }
}
const listLabels = (userId) => q('SELECT l.id, l.name, l.color, COUNT(cl.contact_id) AS total FROM labels l LEFT JOIN contact_labels cl ON cl.label_id=l.id WHERE l.user_id=? GROUP BY l.id, l.name, l.color ORDER BY l.name', [userId]);

// Terapkan perubahan yang dihasilkan bot (data & label), sesuai urutan kejadian
async function applyEvents(userId, contactId, events) {
  for (const e of events) {
    if (e.type === 'var') await setField(contactId, e.key, e.value);
    else if (e.type === 'label') await setLabel(userId, contactId, e.name, e.op === 'add').catch((x) => console.warn('[kontak] label:', x.message));
  }
}

// ---------- menu Kontak ----------
const like = (s) => '%' + String(s).replace(/[\\%_]/g, '\\$&') + '%';
function filter(userId, f = {}) {
  const w = ['c.user_id=?']; const p = [userId];
  const s = cut(f.q, 60);
  if (s) {
    const digits = s.replace(/\D/g, '').replace(/^0/, '');
    w.push(`(c.name LIKE ? OR c.contact_key LIKE ?${digits.length >= 4 ? ' OR c.contact_key LIKE ?' : ''})`); p.push(like(s), like(s));
    if (digits.length >= 4) p.push(like(digits));
  }
  if (f.label) { w.push('EXISTS (SELECT 1 FROM contact_labels x WHERE x.contact_id=c.id AND x.label_id=?)'); p.push(String(f.label)); }
  if (f.status === 'out') w.push('c.opted_out=1');
  if (f.status === 'in') w.push('c.opted_out=0');
  return { where: w.join(' AND '), params: p };
}
async function list(userId, f = {}) {
  const { where, params } = filter(userId, f);
  const per = 50; const page = Math.max(1, Math.min(10000, parseInt(f.page, 10) || 1));
  const total = Number((await one(`SELECT COUNT(*) AS n FROM contacts c WHERE ${where}`, params)).n);
  const rows = await q(`SELECT c.* FROM contacts c WHERE ${where} ORDER BY c.last_message_at IS NULL, c.last_message_at DESC, c.created_at DESC, c.id LIMIT ? OFFSET ?`, [...params, per, (page - 1) * per]);
  const ids = rows.map((r) => r.id);
  const lb = ids.length ? await q('SELECT cl.contact_id, l.id, l.name, l.color FROM contact_labels cl JOIN labels l ON l.id=cl.label_id WHERE cl.contact_id IN (?) ORDER BY l.name', [ids]) : [];
  rows.forEach((r) => { r.labels = lb.filter((x) => x.contact_id === r.id); r.is_phone = isPhone(r.contact_key); });
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / per)) };
}
async function detail(userId, id) {
  const c = await own(userId, id);
  return { id: c.id, key: c.contact_key, is_phone: isPhone(c.contact_key), name: c.name || '', note: c.note || '', opted_out: !!c.opted_out, labels: await labelsOf(c.id), fields: await fieldsOf(c.id) };
}
async function save(userId, id, b) {
  const c = await own(userId, id);
  const out = b.opted_out === true ? 1 : 0;
  await q('UPDATE contacts SET name=?, note=?, opted_out_at=IF(?=1, IF(opted_out=1, opted_out_at, NOW()), NULL), opted_out=? WHERE id=?', [cut(b.name, 100) || null, cut(b.note, 1000) || null, out, out, c.id]);
  if (Array.isArray(b.labels)) {
    await q('DELETE FROM contact_labels WHERE contact_id=?', [c.id]);
    for (const n of [...new Set(b.labels.map((x) => cut(x, 40)).filter(Boolean))].slice(0, 30)) await setLabel(userId, c.id, n, true);
  }
  if (Array.isArray(b.fields)) {
    await q('DELETE FROM contact_fields WHERE contact_id=?', [c.id]);
    for (const x of b.fields.slice(0, MAX_FIELDS)) { const k = F.varName(x && x.key); if (k) await setField(c.id, k, x.value); }
  }
  return detail(userId, c.id);
}
async function create(userId, b) {
  const key = normalizePhone(b.phone);
  if (!/^\d{9,15}$/.test(key)) throw httpError(422, 'Nomor WhatsApp tidak valid');
  if (await one('SELECT id FROM contacts WHERE user_id=? AND contact_key=?', [userId, key])) throw httpError(409, 'Nomor ini sudah ada di Kontak');
  const c = await touch(userId, key, b.name);
  return save(userId, c.id, b);
}
// Impor: satu kontak per baris "nomor, nama, label1|label2"
async function importText(userId, text) {
  let added = 0; let updated = 0; const bad = [];
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw httpError(422, 'Tempel minimal satu baris');
  if (lines.length > 5000) throw httpError(422, 'Maksimal 5.000 baris sekali impor');
  for (const line of lines) {
    const [num, name, labels] = line.split(/[,;\t]/).map((x) => x.trim().replace(/^"|"$/g, ''));
    const key = normalizePhone(num);
    if (!/^\d{9,15}$/.test(key)) { bad.push(line.slice(0, 40)); continue; }
    const old = await one('SELECT id FROM contacts WHERE user_id=? AND contact_key=?', [userId, key]);
    const c = await touch(userId, key, name);
    if (old) { updated++; if (name) await q('UPDATE contacts SET name=? WHERE id=?', [cut(name, 100), c.id]); } else added++;
    for (const l of String(labels || '').split('|').map((x) => cut(x, 40)).filter(Boolean).slice(0, 10)) await setLabel(userId, c.id, l, true);
  }
  return { added, updated, bad: bad.slice(0, 5), bad_total: bad.length };
}
// Nilai CSV: cegah rumus ikut jalan saat dibuka di Excel / Google Sheets
const csvCell = (v) => { let s = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
async function exportCsv(userId, f) {
  const { where, params } = filter(userId, f);
  const rows = await q(`SELECT c.* FROM contacts c WHERE ${where} ORDER BY c.created_at LIMIT 50000`, params);
  const keys = (await q('SELECT DISTINCT cf.field_key AS k FROM contact_fields cf JOIN contacts c ON c.id=cf.contact_id WHERE c.user_id=? ORDER BY k LIMIT 100', [userId])).map((r) => r.k);
  const fv = new Map(); const lv = new Map();
  for (const r of await q('SELECT cf.contact_id, cf.field_key, cf.field_value FROM contact_fields cf JOIN contacts c ON c.id=cf.contact_id WHERE c.user_id=?', [userId])) fv.set(r.contact_id + r.field_key, r.field_value);
  for (const r of await q('SELECT cl.contact_id, l.name FROM contact_labels cl JOIN labels l ON l.id=cl.label_id WHERE l.user_id=?', [userId])) lv.set(r.contact_id, (lv.has(r.contact_id) ? lv.get(r.contact_id) + '|' : '') + r.name);
  const head = ['nomor', 'nama', 'label', 'berhenti_langganan', 'catatan', 'pesan_terakhir', ...keys];
  return '\ufeff' + [head, ...rows.map((c) => [c.contact_key, c.name, lv.get(c.id), c.opted_out ? 'ya' : 'tidak', c.note, c.last_message_at, ...keys.map((k) => fv.get(c.id + k))])].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

// ---------- berhenti berlangganan (STOP) ----------
const DEF = {
  id: { stop_words: 'STOP, BERHENTI', stop_reply: 'Baik, Anda tidak akan menerima pesan promosi dari kami lagi. Balas *START* untuk berlangganan kembali.', start_words: 'START, LANGGANAN', start_reply: 'Terima kasih, Anda akan menerima info dari kami lagi.' },
  en: { stop_words: 'STOP, UNSUBSCRIBE', stop_reply: "Done. You won't receive promotional messages from us anymore. Reply *START* to subscribe again.", start_words: 'START, SUBSCRIBE', start_reply: 'Thank you, you will receive our updates again.' },
};
async function optout(userId) {
  const r = await one('SELECT * FROM optout_settings WHERE user_id=?', [userId]);
  if (r) return { is_enabled: !!r.is_enabled, stop_words: r.stop_words, stop_reply: r.stop_reply || '', start_words: r.start_words, start_reply: r.start_reply || '' };
  const lang = require('../config').DEFAULT_LANG === 'en' ? 'en' : 'id';
  return { is_enabled: true, ...DEF[lang] };
}
async function saveOptout(userId, b) {
  const words = (v) => [...new Set(String(v || '').split(/[,\n|]+/).map((x) => cut(x, 30)).filter(Boolean))].slice(0, 8).join(', ').slice(0, 200);
  const o = { on: b.is_enabled === true ? 1 : 0, sw: words(b.stop_words), sr: cut(b.stop_reply, 500), tw: words(b.start_words), tr: cut(b.start_reply, 500) };
  if (o.on && (!o.sw || !o.tw)) throw httpError(422, 'Kata berhenti dan kata berlangganan lagi wajib diisi');
  await q(`INSERT INTO optout_settings (user_id, is_enabled, stop_words, stop_reply, start_words, start_reply) VALUES (?,?,?,?,?,?)
    ON DUPLICATE KEY UPDATE is_enabled=VALUES(is_enabled), stop_words=VALUES(stop_words), stop_reply=VALUES(stop_reply), start_words=VALUES(start_words), start_reply=VALUES(start_reply)`, [userId, o.on, o.sw, o.sr || null, o.tw, o.tr || null]);
  return optout(userId);
}
const has = (list, t) => String(list).split(/[,|]+/).map((x) => x.trim().toLowerCase()).filter(Boolean).includes(t);

// Pesan pribadi masuk: catat kontak, lalu tangani STOP / START. true = sudah ditangani, bot dan auto-reply tidak perlu menjawab.
async function onIncoming(device, { key, chatJid, name, parsed }) {
  const c = await touch(device.user_id, key, name, true);
  const text = String(parsed.body || '').trim().toLowerCase();
  if (!text || text.length > 30) return false;
  const o = await optout(device.user_id);
  if (!o.is_enabled) return false;
  let reply = null;
  if (!c.opted_out && has(o.stop_words, text)) {
    await q('UPDATE contacts SET opted_out=1, opted_out_at=NOW() WHERE id=?', [c.id]);
    // pesan broadcast yang masih antre untuk kontak ini ikut dibatalkan
    await q("UPDATE messages SET status='failed', error_message='Kontak berhenti berlangganan' WHERE user_id=? AND direction='out' AND status='queued' AND source='broadcast' AND (remote_phone=? OR remote_jid=?)", [device.user_id, key, chatJid]);
    reply = o.stop_reply;
  } else if (c.opted_out && has(o.start_words, text)) {
    await q('UPDATE contacts SET opted_out=0, opted_out_at=NULL WHERE id=?', [c.id]);
    reply = o.start_reply;
  } else return false;
  await q('UPDATE bot_contacts SET timeout_at=NULL WHERE user_id=? AND contact_key=?', [device.user_id, key]);
  if (reply) {
    const user = await one('SELECT * FROM users WHERE id=?', [device.user_id]);
    await require('./messages').createOutgoing(user, { device_id: device.id, to: chatJid, type: 'text', text: reply }, { source: 'auto_reply', allowOffline: true }).catch((e) => console.warn('[kontak] balasan STOP:', e.message));
  }
  return true;
}
// Nomor yang sudah berhenti berlangganan, dari daftar yang diberikan
async function optedOut(userId, numbers) {
  const out = new Set();
  for (let i = 0; i < numbers.length; i += 1000) (await q('SELECT contact_key AS k FROM contacts WHERE user_id=? AND opted_out=1 AND contact_key IN (?)', [userId, numbers.slice(i, i + 1000)])).forEach((r) => out.add(r.k));
  return out;
}
// Nomor kontak yang punya salah satu label dan masih berlangganan
async function numbersByLabels(userId, ids) {
  const l = (Array.isArray(ids) ? ids : []).map(String).slice(0, 50);
  if (!l.length) return [];
  return (await q('SELECT DISTINCT c.contact_key AS k FROM contacts c JOIN contact_labels cl ON cl.contact_id=c.id WHERE c.user_id=? AND c.opted_out=0 AND cl.label_id IN (?)', [userId, l])).map((r) => r.k).filter(isPhone);
}

module.exports = { LABEL_COLORS, touch, own, fieldsOf, labelsOf, setField, setLabel, ensureLabel, listLabels, applyEvents, list, detail, save, create, importText, exportCsv, csvCell, optout, saveOptout, onIncoming, optedOut, numbersByLabels };

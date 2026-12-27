// Data Masuk: isian pelanggan yang disimpan kotak "Simpan data", lengkap dengan nomor tiket dan status.
const { randomInt } = require('crypto');
const { q, one } = require('../db');
const { uuid, httpError } = require('../utils/helpers');
const rt = require('../realtime');
const { csvCell } = require('./contacts');

const STATUS = ['new', 'process', 'done', 'rejected'];
const STATUS_TEXT = { id: { new: 'Baru', process: 'Diproses', done: 'Selesai', rejected: 'Ditolak' }, en: { new: 'New', process: 'In progress', done: 'Done', rejected: 'Rejected' } };
const lang = () => (require('../config').DEFAULT_LANG === 'en' ? 'en' : 'id');
// Tanpa huruf/angka yang mirip (0/O, 1/I). Acak agar nomor orang lain tidak bisa ditebak.
const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ticket = () => 'T' + Array.from({ length: 7 }, () => ABC[randomInt(ABC.length)]).join('');

async function add(userId, deviceId, contact, formName, data) {
  const id = uuid();
  let no = null;
  for (let i = 0; i < 5 && !no; i++) {
    const t = ticket();
    const r = await q('INSERT IGNORE INTO form_entries (id, user_id, device_id, form_name, ticket_no, contact_key, contact_name) VALUES (?,?,?,?,?,?,?)', [id, userId, deviceId, String(formName || 'Data').slice(0, 60), t, contact.key, String(contact.name || '').slice(0, 100) || null]);
    if (r.affectedRows) no = t;
  }
  if (!no) throw new Error('nomor tiket gagal dibuat');
  let i = 0;
  for (const [k, v] of data.slice(0, 60)) await q('INSERT INTO form_entry_fields (id, entry_id, sort_order, field_key, field_value) VALUES (?,?,?,?,?)', [uuid(), id, i++, k, String(v == null ? '' : v).slice(0, 1000)]);
  rt.user(userId, 'form:new', { id, ticket: no, form: formName, name: contact.name || null });
  return no;
}
async function find(userId, no) {
  const r = await one('SELECT status, note FROM form_entries WHERE user_id=? AND ticket_no=?', [userId, String(no).trim().toUpperCase().slice(0, 20)]);
  return r ? { status: STATUS_TEXT[lang()][r.status], note: r.note || '' } : null;
}
const own = async (userId, id) => {
  const r = await one('SELECT * FROM form_entries WHERE id=? AND user_id=?', [id, userId]);
  if (!r) throw httpError(404, 'Data tidak ditemukan');
  return r;
};
function filter(userId, f) {
  const w = ['e.user_id=?']; const p = [userId];
  if (f.form) { w.push('e.form_name=?'); p.push(String(f.form).slice(0, 60)); }
  if (STATUS.includes(f.status)) { w.push('e.status=?'); p.push(f.status); }
  const s = String(f.q || '').trim().slice(0, 60);
  if (s) {
    const l = '%' + s.replace(/[\\%_]/g, '\\$&') + '%';
    w.push('(e.ticket_no LIKE ? OR e.contact_name LIKE ? OR e.contact_key LIKE ? OR EXISTS (SELECT 1 FROM form_entry_fields x WHERE x.entry_id=e.id AND x.field_value LIKE ?))'); p.push(l, l, l, l);
  }
  return { where: w.join(' AND '), params: p };
}
async function withFields(rows) {
  const by = new Map(rows.map((r) => { r.fields = []; return [r.id, r]; }));
  const ids = [...by.keys()];
  for (let i = 0; i < ids.length; i += 500) (await q('SELECT entry_id, field_key, field_value FROM form_entry_fields WHERE entry_id IN (?) ORDER BY entry_id, sort_order', [ids.slice(i, i + 500)])).forEach((x) => by.get(x.entry_id).fields.push({ key: x.field_key, value: x.field_value || '' }));
  return rows;
}
async function list(userId, f = {}) {
  const { where, params } = filter(userId, f);
  const per = 30; const page = Math.max(1, Math.min(10000, parseInt(f.page, 10) || 1));
  const total = Number((await one(`SELECT COUNT(*) AS n FROM form_entries e WHERE ${where}`, params)).n);
  const rows = await withFields(await q(`SELECT e.* FROM form_entries e WHERE ${where} ORDER BY e.created_at DESC, e.id LIMIT ? OFFSET ?`, [...params, per, (page - 1) * per]));
  const forms = (await q('SELECT form_name AS name, COUNT(*) AS total FROM form_entries WHERE user_id=? GROUP BY form_name ORDER BY form_name', [userId]));
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / per)), forms };
}
async function update(user, id, b) {
  const e = await own(user.id, id);
  if (!STATUS.includes(b.status)) throw httpError(422, 'Status tidak valid');
  const text = String(b.message || '').trim();
  if (b.notify === true) {
    if (!text) throw httpError(422, 'Tulis pesan untuk pelanggan');
    if (!e.device_id) throw httpError(422, 'Device asal data ini sudah dihapus');
    await require('./messages').createOutgoing(user, { device_id: e.device_id, to: e.contact_key, type: 'text', text: text.slice(0, 2000) }, { source: 'dashboard' });
  }
  await q('UPDATE form_entries SET status=?, note=? WHERE id=?', [b.status, String(b.note || '').trim().slice(0, 500) || null, e.id]);
}
async function remove(userId, id) { const e = await own(userId, id); await q('DELETE FROM form_entries WHERE id=?', [e.id]); }
async function exportCsv(userId, f) {
  const { where, params } = filter(userId, f);
  const rows = await withFields(await q(`SELECT e.* FROM form_entries e WHERE ${where} ORDER BY e.created_at LIMIT 50000`, params));
  const keys = []; rows.forEach((r) => r.fields.forEach((x) => { if (!keys.includes(x.key)) keys.push(x.key); }));
  const T = STATUS_TEXT[lang()];
  return '\ufeff' + [['tiket', 'form', 'status', 'nomor', 'nama', 'waktu', ...keys, 'catatan'], ...rows.map((r) => [r.ticket_no, r.form_name, T[r.status], r.contact_key, r.contact_name, r.created_at, ...keys.map((k) => (r.fields.find((x) => x.key === k) || {}).value), r.note])].map((r) => r.map(csvCell).join(',')).join('\r\n');
}
module.exports = { add, find, list, update, remove, exportCsv, STATUS, STATUS_TEXT };

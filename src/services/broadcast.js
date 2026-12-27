const { q, one } = require('../db');
const { uuid, httpError, normalizePhone } = require('../utils/helpers');

function parseNumbers(raw) {
  const set = new Set();
  for (const part of String(raw || '').split(/[\s,;]+/)) {
    const p = normalizePhone(part);
    if (p.length >= 9 && p.length <= 15) set.add(p);
  }
  return [...set];
}

async function create(user, body) {
  const device = await one('SELECT id FROM devices WHERE id=? AND user_id=?', [body.device_id, user.id]);
  if (!device) throw httpError(404, 'Device tidak ditemukan');
  const type = ['text', 'image', 'video', 'document'].includes(body.type) ? body.type : 'text';
  const name = String(body.name || '').trim().slice(0, 100) || 'Broadcast';
  const text = String(body.text || '').trim();
  if (type === 'text' && !text) throw httpError(422, 'Isi pesan wajib diisi');
  if (type !== 'text' && !require('../utils/helpers').isSafeMediaUrl(body.media_url, [require('../config').APP_URL])) throw httpError(422, 'Unggah file media terlebih dahulu');
  const contacts = require('./contacts');
  const all = [...new Set([...parseNumbers(body.numbers), ...(await contacts.numbersByLabels(user.id, body.labels))])];
  const stop = await contacts.optedOut(user.id, all);
  const numbers = all.filter((n) => !stop.has(n));
  if (all.length && !numbers.length) throw httpError(422, 'Semua nomor tujuan sudah berhenti berlangganan');
  if (!numbers.length) throw httpError(422, 'Masukkan minimal 1 nomor tujuan');
  if (numbers.length > 5000) throw httpError(422, 'Maksimal 5.000 nomor per broadcast');

  let scheduledAt = null;
  if (body.scheduled_at) {
    const local = String(body.scheduled_at).replace(' ', 'T').slice(0, 16); // input datetime-local (zona waktu aplikasi)
    const d = new Date(local + ':00' + require('../config').UTC_OFFSET);
    if (Number.isNaN(d.getTime())) throw httpError(422, 'Jadwal tidak valid');
    if (d.getTime() > Date.now() + 60000) scheduledAt = local.replace('T', ' ') + ':00';
  }

  const id = uuid();
  await q(`INSERT INTO broadcasts (id, user_id, device_id, name, message_type, message_text, media_url, media_filename, scheduled_at, status)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, [id, user.id, device.id, name, type, text || null, body.media_url || null,
    body.filename ? String(body.filename).slice(0, 255) : null, scheduledAt, scheduledAt ? 'scheduled' : 'draft']);
  const rows = numbers.map((n) => [uuid(), id, n]);
  for (let i = 0; i < rows.length; i += 500) {
    await q('INSERT INTO broadcast_recipients (id, broadcast_id, phone_number) VALUES ?', [rows.slice(i, i + 500)]);
  }
  if (!scheduledAt) await start(id);
  return { id, total: numbers.length, skipped: stop.size, scheduled_at: scheduledAt };
}

// {{nama}}, {{nomor}}, dan data pelanggan lain di isi broadcast. Data yang tidak ada dikosongkan.
async function personal(userId, numbers) {
  const by = new Map();
  for (let i = 0; i < numbers.length; i += 1000) {
    const part = numbers.slice(i, i + 1000);
    (await q('SELECT contact_key, name FROM contacts WHERE user_id=? AND contact_key IN (?)', [userId, part])).forEach((c) => by.set(c.contact_key, { nama: c.name || '' }));
    (await q('SELECT c.contact_key, f.field_key, f.field_value FROM contact_fields f JOIN contacts c ON c.id=f.contact_id WHERE c.user_id=? AND c.contact_key IN (?)', [userId, part])).forEach((f) => { const o = by.get(f.contact_key); if (o && f.field_key !== 'nama') o[f.field_key] = f.field_value || ''; });
  }
  return (n, text) => String(text).replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => { const o = { ...(by.get(n) || {}), nomor: n }; return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : ''; });
}

async function start(id) {
  const b = await one('SELECT * FROM broadcasts WHERE id=?', [id]);
  if (!b || !['draft', 'scheduled'].includes(b.status)) return;
  await q("UPDATE broadcasts SET status='running', started_at=NOW() WHERE id=?", [id]);
  const user = await one('SELECT * FROM users WHERE id=?', [b.user_id]);
  const { createOutgoing } = require('./messages');
  const recipients = await q("SELECT * FROM broadcast_recipients WHERE broadcast_id=? AND status='pending'", [id]);
  const vars = /\{\{\s*\w+\s*\}\}/.test(b.message_text || '') ? await personal(b.user_id, recipients.map((r) => r.phone_number)) : null;
  // kontak bisa berhenti berlangganan setelah broadcast dijadwalkan
  const stop = await require('./contacts').optedOut(b.user_id, recipients.map((r) => r.phone_number));
  for (const r of recipients) {
    try {
      if (stop.has(r.phone_number)) throw new Error('Kontak berhenti berlangganan');
      const out = await createOutgoing(user, {
        device_id: b.device_id, to: r.phone_number, type: b.message_type, text: vars ? vars(r.phone_number, b.message_text) : b.message_text,
        media_url: b.media_url, filename: b.media_filename,
      }, { source: 'broadcast', allowOffline: true });
      await q("UPDATE broadcast_recipients SET status='queued', message_id=? WHERE id=?", [out.id, r.id]);
    } catch (e) {
      await q("UPDATE broadcast_recipients SET status='failed', error_message=? WHERE id=?", [String(e.message).slice(0, 255), r.id]);
    }
  }
}

async function cancel(userId, id) {
  const b = await one('SELECT * FROM broadcasts WHERE id=? AND user_id=?', [id, userId]);
  if (!b) throw httpError(404, 'Broadcast tidak ditemukan');
  if (!['draft', 'scheduled', 'running'].includes(b.status)) throw httpError(409, 'Broadcast sudah selesai');
  await q("UPDATE broadcasts SET status='cancelled' WHERE id=?", [id]);
  await q(`UPDATE messages SET status='failed', error_message='Broadcast dibatalkan'
    WHERE status='queued' AND id IN (SELECT message_id FROM broadcast_recipients WHERE broadcast_id=? AND message_id IS NOT NULL)`, [id]);
  await q("UPDATE broadcast_recipients SET status='failed', error_message='Broadcast dibatalkan' WHERE broadcast_id=? AND status='pending'", [id]);
}

module.exports = { create, start, cancel, parseNumbers };

// Validasi request kirim pesan (dashboard & API) lalu simpan ke antrean.
const { q, one } = require('../db');
const { B } = require('../wa/baileys');
const { uuid, httpError, toJid, normalizePhone, jidToPhone, isPhoneJid, isSafeMediaUrl } = require('../utils/helpers');
const safeMedia = (u) => isSafeMediaUrl(u, [require('../config').APP_URL]);

const TYPES = ['text', 'image', 'video', 'document', 'audio', 'location', 'buttons', 'list', 'poll'];
const BUTTON_TYPES = ['reply', 'url', 'copy', 'call'];
const isHttp = (u) => /^https?:\/\//i.test(String(u || ''));
const cut = (v, n) => (v == null || v === '' ? null : String(v).slice(0, n));
const slug = (s) => String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 100);

function validate(p) {
  const type = p.type || 'text';
  if (!TYPES.includes(type)) throw httpError(422, 'type tidak dikenal. Pilihan: ' + TYPES.join(', '));
  const jid = toJid(p.to);
  if (!jid) throw httpError(422, 'Nomor tujuan (to) tidak valid');

  const body = p.text ?? p.caption ?? null;
  const m = {
    message_type: type,
    remote_jid: jid,
    remote_phone: isPhoneJid(jid) ? jidToPhone(jid) : null,
    body: body == null ? null : String(body).slice(0, 4096),
    footer: cut(p.footer, 60),
    media_url: p.media_url || null,
    media_mime: cut(p.mimetype, 100),
    media_filename: cut(p.filename, 255),
    is_voice_note: p.ptt === true || p.ptt === 1 || p.ptt === '1' || p.ptt === 'true' ? 1 : 0,
    latitude: null,
    longitude: null,
    location_name: null,
    link_preview: [false, 0, '0', 'false'].includes(p.link_preview) ? 0 : 1,
    list_button_text: null,
    buttons: [],
    listItems: [],
    pollOptions: [],
    poll_multi: 0,
  };

  switch (type) {
    case 'text':
      if (!m.body || !m.body.trim()) throw httpError(422, 'text wajib diisi');
      break;
    case 'image': case 'video': case 'document': case 'audio':
      if (!safeMedia(m.media_url)) throw httpError(422, 'media_url wajib berupa URL http(s) publik (bukan alamat internal)');
      if (type === 'document' && !m.media_filename) {
        m.media_filename = decodeURIComponent(m.media_url.split('?')[0].split('/').pop() || 'dokumen').slice(0, 255);
      }
      break;
    case 'location': {
      const lat = Number(p.latitude);
      const lng = Number(p.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        throw httpError(422, 'latitude dan longitude wajib berupa angka yang valid');
      }
      m.latitude = lat;
      m.longitude = lng;
      m.location_name = cut(p.location_name ?? p.name, 100);
      break;
    }
    case 'buttons': {
      if (!m.body || !m.body.trim()) throw httpError(422, 'text wajib diisi untuk pesan tombol');
      if (m.media_url && !safeMedia(m.media_url)) throw httpError(422, 'media_url harus URL http(s) publik (bukan alamat internal)');
      const list = Array.isArray(p.buttons) ? p.buttons : [];
      if (list.length < 1 || list.length > 3) throw httpError(422, 'buttons harus berisi 1 sampai 3 tombol');
      m.buttons = list.map((b, i) => {
        const t = b.type || 'reply';
        if (!BUTTON_TYPES.includes(t)) throw httpError(422, `Tipe tombol ke-${i + 1} harus: ${BUTTON_TYPES.join(', ')}`);
        const label = String(b.label ?? b.text ?? '').trim();
        if (!label || label.length > 20) throw httpError(422, `Label tombol ke-${i + 1} wajib diisi, maksimal 20 karakter`);
        let value = String(b.value ?? b.id ?? b.url ?? '').trim();
        if (!value && t === 'reply') value = slug(label);
        if (!value) throw httpError(422, `value tombol ke-${i + 1} wajib diisi`);
        if (t === 'url' && !isHttp(value)) throw httpError(422, `Tombol ke-${i + 1}: URL harus diawali http:// atau https://`);
        if (t === 'call') value = normalizePhone(value);
        return { button_type: t, label, value: value.slice(0, 500), sort_order: i };
      });
      break;
    }
    case 'list': {
      if (!m.body || !m.body.trim()) throw httpError(422, 'text wajib diisi untuk pesan list');
      m.list_button_text = String(p.button_text || 'Lihat pilihan').trim().slice(0, 20);
      const sections = Array.isArray(p.sections) ? p.sections : [];
      let idx = 0;
      for (const s of sections) {
        const st = String(s.title || 'Pilihan').trim().slice(0, 24) || 'Pilihan';
        for (const r of Array.isArray(s.rows) ? s.rows : []) {
          const title = String(r.title || '').trim();
          if (!title) continue;
          m.listItems.push({
            section_title: st,
            sort_order: idx++,
            row_key: String(r.id || r.row_key || slug(title)).slice(0, 100),
            title: title.slice(0, 24),
            description: cut(r.description, 72),
          });
        }
      }
      if (!m.listItems.length) throw httpError(422, 'sections minimal berisi 1 baris (rows)');
      if (m.listItems.length > 10) throw httpError(422, 'List maksimal 10 baris');
      break;
    }
    case 'poll': {
      if (!m.body || !m.body.trim()) throw httpError(422, 'text (pertanyaan poll) wajib diisi');
      m.body = m.body.trim().slice(0, 255);
      const opts = (Array.isArray(p.options) ? p.options : []).map((o) => String(o ?? '').trim().slice(0, 100)).filter(Boolean);
      if (opts.length < 2 || opts.length > 12) throw httpError(422, 'options harus berisi 2 sampai 12 pilihan');
      if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) throw httpError(422, 'Pilihan poll tidak boleh sama');
      m.pollOptions = opts;
      m.poll_multi = [true, 1, '1', 'true'].includes(p.multiple) ? 1 : 0;
      break;
    }
    default:
      break;
  }
  return m;
}

/**
 * Buat pesan keluar dan masukkan ke antrean.
 * opt.source: dashboard | api | broadcast | auto_reply
 * opt.allowOffline: tetap antre walau device belum terhubung
 */
async function createOutgoing(user, payload, opt = {}) {
  const device = await one('SELECT * FROM devices WHERE id=? AND user_id=?', [payload.device_id, user.id]);
  if (!device) throw httpError(404, 'device_id tidak ditemukan');
  const m = validate(payload);
  // URL media luar: periksa juga hasil resolusi DNS-nya (anti-SSRF); berkas unggahan sendiri tidak perlu
  if (m.media_url && !String(m.media_url).startsWith(require('../config').APP_URL + '/uploads/')) {
    await require('../utils/safeUrl').assertPublicUrl(m.media_url).catch(() => { throw httpError(422, 'media_url wajib berupa URL http(s) publik (bukan alamat internal)'); });
  }

  const sm = require('../wa/SessionManager');
  if (!opt.allowOffline && !sm.isConnected(device.id)) throw httpError(409, 'Device belum terhubung. Hubungkan dengan scan QR terlebih dahulu.');

  // Prioritas tinggi (OTP): didahulukan dari antrean biasa dengan jeda pendek (1-2 dtk).
  // Dibatasi 60 pesan prioritas per menit per device; sisanya otomatis diperlakukan sebagai pesan biasa agar nomor tetap aman.
  let priority = 0;
  if (opt.priority) {
    const c = await one("SELECT COUNT(*) AS n FROM messages WHERE device_id=? AND direction='out' AND priority=1 AND created_at > DATE_SUB(NOW(), INTERVAL 60 SECOND)", [device.id]);
    priority = Number(c.n) < 60 ? 1 : 0;
  }

  await require('./flood').check(device, m.remote_jid, { source: opt.source, priority });

  if (m.message_type === 'text' && payload.link_preview === undefined) m.link_preview = device.link_preview ? 1 : 0;

  const id = uuid();
  const waId = B().generateMessageID();
  await q(`INSERT INTO messages (id, user_id, device_id, direction, remote_jid, remote_phone, message_type, body, footer, media_url, media_mime,
      media_filename, is_voice_note, latitude, longitude, location_name, link_preview, list_button_text, poll_multi, wa_message_id, status, source, sent_by, priority, created_at)
    VALUES (?,?,?,'out',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?,?,DATE_ADD(NOW(), INTERVAL ? SECOND))`, [
    id, user.id, device.id, m.remote_jid, m.remote_phone, m.message_type, m.body, m.footer, m.media_url, m.media_mime,
    m.media_filename, m.is_voice_note, m.latitude, m.longitude, m.location_name, m.link_preview, m.list_button_text, m.poll_multi, waId, opt.source || 'api',
    opt.sentBy || null, priority, Math.max(0, Math.min(900, Number(opt.offsetSec) || 0)),
  ]);
  for (let i = 0; i < m.pollOptions.length; i++) {
    await q('INSERT INTO message_poll_options (id, message_id, sort_order, label) VALUES (?,?,?,?)', [uuid(), id, i, m.pollOptions[i]]);
  }
  for (const b of m.buttons) {
    await q('INSERT INTO message_buttons (id, message_id, sort_order, button_type, label, value) VALUES (?,?,?,?,?,?)',
      [uuid(), id, b.sort_order, b.button_type, b.label, b.value]);
  }
  for (const it of m.listItems) {
    await q('INSERT INTO message_list_items (id, message_id, section_title, sort_order, row_key, title, description) VALUES (?,?,?,?,?,?,?)',
      [uuid(), id, it.section_title, it.sort_order, it.row_key, it.title, it.description]);
  }

  require('../wa/queue').kick(device.id);
  require('../realtime').user(user.id, 'message:out', {
    id, device_id: device.id, key: m.remote_phone || m.remote_jid, type: m.message_type, body: m.body, footer: m.footer, media_url: m.media_url,
    filename: m.media_filename, latitude: m.latitude, longitude: m.longitude, location_name: m.location_name, status: 'queued',
    buttons: m.buttons.map((b) => ({ type: b.button_type, label: b.label })), list_button: m.list_button_text,
    list_items: m.listItems.map((i) => ({ title: i.title })), poll_options: m.pollOptions, created_at: new Date(Date.now() + require('../config').UTC_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' '),
    source: opt.source || 'api', sent_by: opt.sentBy || null,
  });
  return { id, wa_message_id: waId, status: 'queued', priority: priority ? 'high' : 'normal', to: m.remote_phone || m.remote_jid, type: m.message_type, device_id: device.id };
}

// Detail pesan lengkap untuk API & dashboard
async function getDetail(userId, id) {
  const m = await one(`SELECT m.*, d.name AS device_name FROM messages m JOIN devices d ON d.id=m.device_id
    WHERE m.id=? AND m.user_id=?`, [id, userId]);
  if (!m) throw httpError(404, 'Pesan tidak ditemukan');
  const buttons = await q('SELECT button_type AS type, label, value FROM message_buttons WHERE message_id=? ORDER BY sort_order', [id]);
  const items = await q('SELECT section_title, row_key AS id, title, description FROM message_list_items WHERE message_id=? ORDER BY sort_order', [id]);
  const pollOpts = await q('SELECT label FROM message_poll_options WHERE message_id=? ORDER BY sort_order', [id]);
  const reactions = await q('SELECT reactor_jid, from_me, emoji FROM message_reactions WHERE message_id=? ORDER BY created_at', [id]);
  const events = await q('SELECT status, participant_jid, event_at FROM message_status_events WHERE message_id=? ORDER BY event_at', [id]);
  return {
    id: m.id,
    device_id: m.device_id,
    device_name: m.device_name,
    direction: m.direction,
    chat: m.remote_jid,
    phone: m.remote_phone || (isPhoneJid(m.remote_jid) ? jidToPhone(m.remote_jid) : null),
    sender_name: m.sender_name,
    type: m.message_type,
    text: m.body,
    footer: m.footer,
    media_url: m.media_url,
    filename: m.media_filename,
    latitude: m.latitude,
    longitude: m.longitude,
    location_name: m.location_name,
    button_text: m.list_button_text,
    buttons,
    list_items: items,
    poll_options: pollOpts.map((o) => o.label),
    poll_multiple: !!m.poll_multi,
    reactions: reactions.map((r) => ({ from: r.from_me ? 'me' : jidToPhone(r.reactor_jid), emoji: r.emoji })),
    deleted_at: m.deleted_at,
    button_id: m.reply_button_id,
    used_fallback: !!m.used_fallback,
    status: m.status,
    error: m.error_message,
    source: m.source,
    is_read_by_us: !!m.is_read_by_us,
    created_at: m.created_at,
    sent_at: m.sent_at,
    delivered_at: m.delivered_at,
    read_at: m.read_at,
    group_receipts: events.filter((e) => e.participant_jid).map((e) => ({ participant: jidToPhone(e.participant_jid), status: e.status, at: e.event_at })),
    timeline: events.filter((e) => !e.participant_jid).map((e) => ({ status: e.status, at: e.event_at })),
  };
}


// ---------- aksi pada pesan yang sudah ada: reaksi, hapus untuk semua, forward ----------
const FORWARDABLE = ['text', 'image', 'video', 'document', 'audio', 'location'];

async function loadTarget(userId, id) {
  const m = await one('SELECT * FROM messages WHERE id=? AND user_id=?', [id, userId]);
  if (!m) throw httpError(404, 'Pesan tidak ditemukan');
  if (m.deleted_at) throw httpError(409, 'Pesan sudah dihapus');
  if (!m.wa_message_id) throw httpError(409, 'Pesan belum memiliki ID WhatsApp');
  return m;
}
function liveSock(deviceId) {
  const sm = require('../wa/SessionManager');
  if (!sm.isConnected(deviceId)) throw httpError(409, 'Device belum terhubung');
  return sm.get(deviceId);
}
const keyOf = (m) => ({
  remoteJid: m.remote_jid, id: m.wa_message_id, fromMe: m.direction === 'out',
  ...(m.direction === 'in' && m.sender_jid ? { participant: m.sender_jid } : {}),
});

// Beri atau hapus reaksi emoji (emoji kosong = hapus reaksi kita)
async function react(userId, id, emoji) {
  const m = await loadTarget(userId, id);
  if (m.direction === 'out' && !['sent', 'delivered', 'read', 'played'].includes(m.status)) throw httpError(409, 'Pesan belum terkirim');
  const e = String(emoji ?? '').trim();
  if (e.length > 8) throw httpError(422, 'emoji tidak valid');
  if (e && !/\p{Extended_Pictographic}/u.test(e)) throw httpError(422, 'emoji tidak valid');
  const sock = liveSock(m.device_id);
  await sock.sendMessage(m.remote_jid, { react: { text: e, key: keyOf(m) } });
  const me = String(sock.user?.id || 'me').replace(/:\d+@/, '@');
  if (e) {
    await q(`INSERT INTO message_reactions (id, message_id, reactor_jid, from_me, emoji) VALUES (?,?,?,1,?)
      ON DUPLICATE KEY UPDATE emoji=VALUES(emoji), created_at=NOW()`, [uuid(), m.id, me, e]);
  } else {
    await q('DELETE FROM message_reactions WHERE message_id=? AND from_me=1', [m.id]);
  }
  require('../realtime').user(userId, 'message:reaction', { id: m.id, device_id: m.device_id, from: 'me', emoji: e });
  return { id: m.id, emoji: e };
}

// Tarik kembali pesan keluar (hapus untuk semua orang)
async function revoke(userId, id) {
  const m = await loadTarget(userId, id);
  if (m.direction !== 'out') throw httpError(403, 'Hanya pesan keluar yang bisa dihapus untuk semua orang');
  if (!['sent', 'delivered', 'read', 'played'].includes(m.status)) throw httpError(409, 'Pesan belum terkirim');
  const sock = liveSock(m.device_id);
  await sock.sendMessage(m.remote_jid, { delete: keyOf(m) });
  await q('UPDATE messages SET deleted_at=NOW() WHERE id=?', [m.id]);
  require('../realtime').user(userId, 'message:deleted', { id: m.id, device_id: m.device_id });
  return { id: m.id, deleted: true };
}

// Teruskan isi pesan ke nomor/grup lain lewat antrean biasa (ikut jeda anti-ban)
async function forward(user, id, { to, device_id }, opt = {}) {
  const m = await one('SELECT * FROM messages WHERE id=? AND user_id=?', [id, user.id]);
  if (!m) throw httpError(404, 'Pesan tidak ditemukan');
  if (m.deleted_at) throw httpError(409, 'Pesan sudah dihapus');
  if (!FORWARDABLE.includes(m.message_type)) throw httpError(422, 'Tipe pesan ini tidak bisa diteruskan. Bisa: ' + FORWARDABLE.join(', '));
  const p = { device_id: device_id || m.device_id, to, type: m.message_type, text: m.body, caption: m.body };
  if (m.media_url) { p.media_url = m.media_url; p.filename = m.media_filename; p.mimetype = m.media_mime; p.ptt = !!m.is_voice_note; }
  if (m.message_type === 'location') { p.latitude = m.latitude; p.longitude = m.longitude; p.location_name = m.location_name; }
  return createOutgoing(user, p, { source: opt.source || 'api', allowOffline: !!opt.allowOffline, sentBy: opt.sentBy });
}

// Tandai pesan masuk sudah dibaca (centang biru di HP lawan bicara)
async function markRead(userId, id) {
  const m = await one("SELECT * FROM messages WHERE id=? AND user_id=? AND direction='in'", [id, userId]);
  if (!m) throw httpError(404, 'Pesan masuk tidak ditemukan');
  if (m.is_read_by_us) return { already: true };
  const sm = require('../wa/SessionManager');
  const sock = sm.get(m.device_id);
  if (!sock || !sm.isConnected(m.device_id)) throw httpError(409, 'Device belum terhubung');
  await sock.readMessages([{ remoteJid: m.remote_jid, id: m.wa_message_id, participant: m.sender_jid || undefined, fromMe: false }]);
  await q('UPDATE messages SET is_read_by_us=1 WHERE id=?', [id]);
  return { already: false };
}

module.exports = { validate, createOutgoing, getDetail, markRead, react, revoke, forward, TYPES };

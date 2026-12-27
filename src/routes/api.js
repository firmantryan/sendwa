// REST API publik: APP_URL/api/v1  (header X-API-Key)
const express = require('express');
const { q, one } = require('../db');
const { ah, httpError, sha256, rateLimit, toJid, jidToPhone, uuid, randomToken, isSafeWebhookUrl } = require('../utils/helpers');
const { upload, publicUrl, saveBase64 } = require('../utils/upload');
const msgSvc = require('../services/messages');
const sm = require('../wa/SessionManager');
const groups = require('../services/groups');

const r = express.Router();

// /media/base64 membawa file di dalam JSON, jadi batasnya lebih besar
const jsonSmall = express.json({ limit: '1mb' });
const jsonBig = express.json({ limit: '24mb' });

r.use(ah(async (req, res, next) => {
  const key = req.get('X-API-Key') || req.query.api_key;
  if (!key) throw httpError(401, 'Header X-API-Key wajib diisi');
  const row = await one(`SELECT k.id AS key_id, u.* FROM api_keys k JOIN users u ON u.id=k.user_id
    WHERE k.key_hash=? AND k.revoked_at IS NULL`, [sha256(key)]);
  if (!row) throw httpError(401, 'API key tidak valid');
  if (row.status !== 'active') throw httpError(403, 'Akun dinonaktifkan');
  req.user = row;
  q('UPDATE api_keys SET last_used_at=NOW() WHERE id=?', [row.key_id]).catch(() => {});
  next();
}));

r.use(rateLimit({ windowMs: 60 * 1000, max: 120, key: (req) => req.user.key_id }));

// parser dipasang setelah autentikasi agar request tanpa key tidak bisa memaksa server membaca body besar
r.use((req, res, next) => (req.path === '/media/base64' ? jsonBig : jsonSmall)(req, res, next));

r.get('/devices', ah(async (req, res) => {
  const rows = await q('SELECT id, name, phone_number, wa_name, status, last_connected_at FROM devices WHERE user_id=? ORDER BY created_at', [req.user.id]);
  res.json({ ok: true, data: rows });
}));

r.post('/messages', ah(async (req, res) => {
  const b = req.body || {};
  const pr = b.priority === undefined || b.priority === null || b.priority === '' ? 'normal' : String(b.priority).toLowerCase();
  if (!['normal', 'high'].includes(pr)) throw httpError(422, 'priority harus "normal" atau "high"');
  const high = pr === 'high' || [true, 1, '1', 'true'].includes(b.otp);
  const out = await msgSvc.createOutgoing(req.user, b, { source: 'api', allowOffline: !!b.queue_if_offline, priority: high });
  res.status(201).json({ ok: true, data: out });
}));

// ---- Webhook lewat API (dipakai node n8n untuk mendaftar otomatis saat workflow diaktifkan) ----
const HOOK_EVENTS = { 'message.in': 'on_message_in', 'message.status': 'on_message_status', connection: 'on_connection' };
const hookDto = (w) => ({
  id: w.id, device_id: w.device_id, url: w.url, is_active: !!w.is_active, created_at: w.created_at,
  events: Object.keys(HOOK_EVENTS).filter((e) => w[HOOK_EVENTS[e]]),
});

r.get('/webhooks', ah(async (req, res) => {
  const rows = await q('SELECT w.* FROM webhooks w JOIN devices d ON d.id=w.device_id WHERE d.user_id=? ORDER BY w.created_at DESC', [req.user.id]);
  res.json({ ok: true, data: rows.map(hookDto) });
}));

// Idempoten per (device_id, url): memanggil ulang memperbarui event dan mengembalikan webhook yang sama beserta secret-nya.
r.post('/webhooks', ah(async (req, res) => {
  const d = await one('SELECT id FROM devices WHERE id=? AND user_id=?', [req.body?.device_id, req.user.id]);
  if (!d) throw httpError(404, 'device_id tidak ditemukan');
  const url = String(req.body?.url || '').trim().slice(0, 500);
  if (!isSafeWebhookUrl(url)) throw httpError(422, 'URL webhook tidak valid (harus http/https publik, bukan localhost atau jaringan privat)');
  await require('../utils/safeUrl').assertPublicUrl(url).catch(() => { throw httpError(422, 'URL webhook tidak valid (harus http/https publik, bukan localhost atau jaringan privat)'); });
  const events = Array.isArray(req.body?.events) && req.body.events.length ? req.body.events : ['message.in'];
  if (events.some((e) => !HOOK_EVENTS[e])) throw httpError(422, 'events harus berisi: message.in, message.status, connection');
  const f = (e) => (events.includes(e) ? 1 : 0);
  const cur = await one('SELECT * FROM webhooks WHERE device_id=? AND url=?', [d.id, url]);
  if (cur) {
    await q('UPDATE webhooks SET on_message_in=?, on_message_status=?, on_connection=?, is_active=1 WHERE id=?', [f('message.in'), f('message.status'), f('connection'), cur.id]);
    return res.status(200).json({ ok: true, data: { ...hookDto({ ...cur, on_message_in: f('message.in'), on_message_status: f('message.status'), on_connection: f('connection'), is_active: 1 }), secret: cur.secret } });
  }
  const id = uuid(); const secret = randomToken(18);
  await q('INSERT INTO webhooks (id, device_id, url, secret, on_message_in, on_message_status, on_connection) VALUES (?,?,?,?,?,?,?)',
    [id, d.id, url, secret, f('message.in'), f('message.status'), f('connection')]);
  const row = await one('SELECT * FROM webhooks WHERE id=?', [id]);
  res.status(201).json({ ok: true, data: { ...hookDto(row), secret } });
}));

r.delete('/webhooks/:id', ah(async (req, res) => {
  const x = await q('DELETE w FROM webhooks w JOIN devices d ON d.id=w.device_id WHERE w.id=? AND d.user_id=?', [req.params.id, req.user.id]);
  if (!x.affectedRows) throw httpError(404, 'Webhook tidak ditemukan');
  res.json({ ok: true });
}));

r.get('/messages', ah(async (req, res) => {
  const where = ['user_id=?'];
  const params = [req.user.id];
  if (req.query.direction === 'in' || req.query.direction === 'out') { where.push('direction=?'); params.push(req.query.direction); }
  if (req.query.device_id) { where.push('device_id=?'); params.push(req.query.device_id); }
  if (req.query.status) { where.push('status=?'); params.push(req.query.status); }
  if (req.query.since) { where.push('created_at >= ?'); params.push(String(req.query.since).replace('T', ' ').slice(0, 19)); }
  if (req.query.unread === '1') where.push("direction='in' AND is_read_by_us=0");
  if (req.query.chat) {
    const c = String(req.query.chat).trim();
    const jid = toJid(c);
    if (!jid) throw httpError(422, 'chat tidak valid (nomor atau JID)');
    where.push('(remote_jid=? OR remote_phone=?)'); params.push(jid, jidToPhone(jid));
  }
  if (req.query.before) { where.push('created_at < ?'); params.push(String(req.query.before).replace('T', ' ').slice(0, 19)); }
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const rows = await q(`SELECT id, device_id, direction, remote_jid, remote_phone, sender_name, message_type, body, media_url, reply_button_id,
      status, is_read_by_us, used_fallback, created_at, sent_at, delivered_at, read_at
    FROM messages WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ${limit}`, params);
  res.json({
    ok: true,
    data: rows.map((m) => ({
      id: m.id, device_id: m.device_id, direction: m.direction, chat: m.remote_jid, phone: m.remote_phone, name: m.sender_name,
      type: m.message_type, text: m.body, media_url: m.media_url, button_id: m.reply_button_id, status: m.status,
      is_read_by_us: !!m.is_read_by_us, used_fallback: !!m.used_fallback, created_at: m.created_at, sent_at: m.sent_at,
      delivered_at: m.delivered_at, read_at: m.read_at,
    })),
  });
}));

r.get('/messages/:id', ah(async (req, res) => {
  res.json({ ok: true, data: await msgSvc.getDetail(req.user.id, req.params.id) });
}));

r.post('/messages/:id/read', ah(async (req, res) => {
  await msgSvc.markRead(req.user.id, req.params.id);
  res.json({ ok: true });
}));


// ---- Aksi pada pesan: reaksi, hapus untuk semua orang, teruskan ----
r.post('/messages/:id/react', ah(async (req, res) => {
  res.json({ ok: true, data: await msgSvc.react(req.user.id, req.params.id, req.body?.emoji) });
}));

r.post('/messages/:id/revoke', ah(async (req, res) => {
  res.json({ ok: true, data: await msgSvc.revoke(req.user.id, req.params.id) });
}));

r.post('/messages/:id/forward', ah(async (req, res) => {
  const out = await msgSvc.forward(req.user, req.params.id, { to: req.body?.to, device_id: req.body?.device_id }, { source: 'api', allowOffline: !!req.body?.queue_if_offline });
  res.status(201).json({ ok: true, data: out });
}));

// ---- Daftar chat (ringkasan percakapan terakhir per kontak/grup) ----
r.get('/chats', ah(async (req, res) => {
  const where = ['m.user_id=?'];
  const params = [req.user.id];
  if (req.query.device_id) { where.push('m.device_id=?'); params.push(req.query.device_id); }
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const rows = await q(`SELECT m.device_id, m.remote_jid, MAX(m.remote_phone) AS phone, MAX(m.created_at) AS last_at,
      SUM(m.direction='in' AND m.is_read_by_us=0) AS unread, COUNT(*) AS total,
      SUBSTRING_INDEX(GROUP_CONCAT(m.id ORDER BY m.created_at DESC, m.id DESC), ',', 1) AS last_id
    FROM messages m WHERE ${where.join(' AND ')} GROUP BY m.device_id, m.remote_jid
    ORDER BY last_at DESC LIMIT ${limit} OFFSET ${offset}`, params);
  const ids = rows.map((x) => x.last_id);
  const last = ids.length ? await q(`SELECT id, direction, message_type, body, sender_name FROM messages WHERE id IN (${ids.map(() => '?').join(',')})`, ids) : [];
  const by = Object.fromEntries(last.map((x) => [x.id, x]));
  res.json({
    ok: true,
    data: rows.map((c) => {
      const l = by[c.last_id] || {};
      return {
        device_id: c.device_id, chat: c.remote_jid, phone: c.phone, is_group: c.remote_jid.endsWith('@g.us'),
        name: l.direction === 'in' ? l.sender_name || null : null, last_message: { type: l.message_type, text: l.body, direction: l.direction },
        last_at: c.last_at, unread: Number(c.unread) || 0, total: Number(c.total),
      };
    }),
  });
}));

// ---- Grup & community (langsung ke WhatsApp, tidak lewat antrean) ----
const grpLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 20, key: (req) => 'grp-create:' + req.user.id });
const dev = (req) => req.query.device_id || req.body?.device_id;
const G = (fn) => ah(async (req, res) => res.json({ ok: true, data: await fn(req) }));

r.get('/groups', G((req) => groups.list(req.user, dev(req), { fresh: req.query.fresh === '1' })));
r.post('/groups', grpLimit, ah(async (req, res) => res.status(201).json({ ok: true, data: await groups.create(req.user, dev(req), req.body || {}) })));
r.post('/groups/join', G((req) => groups.join(req.user, dev(req), req.body?.code || req.body?.link)));
r.get('/groups/invite-info', G((req) => groups.inviteInfo(req.user, dev(req), req.query.code || req.query.link)));
r.get('/groups/:id', G((req) => groups.get(req.user, dev(req), req.params.id)));
r.patch('/groups/:id', G((req) => groups.update(req.user, dev(req), req.params.id, req.body || {})));
r.post('/groups/:id/participants', G((req) => groups.participants(req.user, dev(req), req.params.id, req.body?.action, req.body?.participants)));
r.get('/groups/:id/invite', G((req) => groups.invite(req.user, dev(req), req.params.id)));
r.post('/groups/:id/invite/revoke', G((req) => groups.invite(req.user, dev(req), req.params.id, { revoke: true })));
r.get('/groups/:id/requests', G((req) => groups.requests(req.user, dev(req), req.params.id)));
r.post('/groups/:id/requests', G((req) => groups.requests(req.user, dev(req), req.params.id, req.body?.action, req.body?.participants)));
r.post('/groups/:id/leave', G((req) => groups.leave(req.user, dev(req), req.params.id)));

r.get('/communities', G((req) => groups.communities(req.user, dev(req))));
r.post('/communities', grpLimit, ah(async (req, res) => res.status(201).json({ ok: true, data: await groups.communityCreate(req.user, dev(req), req.body || {}) })));
r.post('/communities/join', G((req) => groups.communityJoin(req.user, dev(req), req.body?.code || req.body?.link)));
r.get('/communities/:id', G((req) => groups.communityGet(req.user, dev(req), req.params.id)));
r.patch('/communities/:id', G((req) => groups.communityUpdate(req.user, dev(req), req.params.id, req.body || {})));
r.post('/communities/:id/groups', grpLimit, ah(async (req, res) => res.status(201).json({ ok: true, data: await groups.communityCreateGroup(req.user, dev(req), req.params.id, req.body || {}) })));
r.post('/communities/:id/link', G((req) => groups.communityLink(req.user, dev(req), req.params.id, req.body?.group_id)));
r.post('/communities/:id/unlink', G((req) => groups.communityLink(req.user, dev(req), req.params.id, req.body?.group_id, true)));
r.post('/communities/:id/participants', G((req) => groups.communityParticipants(req.user, dev(req), req.params.id, req.body?.action, req.body?.participants)));
r.post('/communities/:id/leave', G((req) => groups.communityLeave(req.user, dev(req), req.params.id)));

r.post('/media', upload.single('file'), ah(async (req, res) => {
  if (!req.file) throw httpError(422, 'Kirim file pada field "file" (multipart/form-data)');
  res.status(201).json({ ok: true, data: { media_url: publicUrl(req.file.path), filename: req.file.originalname, mimetype: req.file.mimetype, size: req.file.size } });
}));

r.post('/media/base64', ah(async (req, res) => {
  const f = saveBase64({ filename: req.body?.filename, mimetype: req.body?.mimetype, data: req.body?.data });
  res.status(201).json({ ok: true, data: { media_url: publicUrl(f.path), filename: f.filename, mimetype: f.mimetype, size: f.size } });
}));

r.post('/check-number', ah(async (req, res) => {
  const device = await one('SELECT id FROM devices WHERE id=? AND user_id=?', [req.body?.device_id, req.user.id]);
  if (!device) throw httpError(404, 'device_id tidak ditemukan');
  if (!sm.isConnected(device.id)) throw httpError(409, 'Device belum terhubung');
  const jid = toJid(req.body?.phone);
  if (!jid) throw httpError(422, 'phone tidak valid');
  const [result] = await sm.get(device.id).onWhatsApp(jidToPhone(jid));
  res.json({ ok: true, data: { phone: jidToPhone(jid), exists: !!result?.exists, jid: result?.jid || null } });
}));

r.use((req, res) => res.status(404).json({ ok: false, error: 'Endpoint tidak ditemukan' }));

module.exports = r;

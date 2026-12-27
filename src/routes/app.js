// Setup awal, login, dashboard, endpoint AJAX dashboard, dan API v1
const express = require('express');
const bcrypt = require('bcryptjs');
const cfg = require('../config');
const { q, one } = require('../db');
const {
  uuid, ah, httpError, normalizePhone, sha256, randomToken, rateLimit, isSafeWebhookUrl, isSafeMediaUrl, toJid,
} = require('../utils/helpers');
const { upload, publicUrl } = require('../utils/upload');
const platformAI = require('../services/aiPlatform');
const botAssist = require('../services/botAssist');
const setup = require('../services/setup');
const totp = require('../services/totp');
const QRCode = require('qrcode');
const msgSvc = require('../services/messages');
const groupSvc = require('../services/groups');
const bcSvc = require('../services/broadcast');
const contacts = require('../services/contacts');
const forms = require('../services/forms');
const webhook = require('../services/webhook');
const sm = require('../wa/SessionManager');
const { isLinked } = require('../wa/authState');
const migrate = require('../migrate');
const botSvc = require('../services/bot');
const aiSvc = require('../services/ai');
const dsSvc = require('../services/datasource');

const PAGE_SIZE = 30;

const log = (userId, action, targetId, ip) => q('INSERT INTO activity_logs (id, user_id, action, target_id, ip_address) VALUES (?,?,?,?,?)',
  [uuid(), userId, action, targetId || null, ip || null]).catch(() => {});

const regenerate = (req) => new Promise((resolve, reject) => req.session.regenerate((e) => (e ? reject(e) : resolve())));

const USER_COLS = 'id, name, email, role, owner_id, status, totp_enabled, created_at';

async function loadUser(req, res, next) {
  res.locals.user = null;
  res.locals.path = req.path;
  res.locals.csBadge = 0;
  if (req.session?.userId) {
    const u = await one(`SELECT ${USER_COLS} FROM users WHERE id=?`, [req.session.userId]);
    let eff = u;
    if (u && u.status === 'active' && u.role === 'cs') {
      // Anggota tim CS bekerja atas nama pemiliknya: semua data memakai id pemilik, identitas diri tetap tersimpan di req.actor
      const o = await one(`SELECT ${USER_COLS} FROM users WHERE id=?`, [u.owner_id]);
      eff = o && o.status === 'active' ? { ...o, role: 'cs', is_cs: true, name: u.name, email: u.email } : null;
    }
    if (u && u.status === 'active' && eff) {
      req.user = eff;
      req.actor = u;
      res.locals.user = eff;
      try {
        const cb = await one('SELECT COUNT(*) AS n FROM bot_contacts WHERE user_id=? AND needs_cs=1', [eff.id]);
        res.locals.csBadge = Number(cb?.n || 0);
      } catch { res.locals.csBadge = 0; }
    } else {
      req.session.userId = null;
    }
  }
  next();
}

function requireLogin(req, res, next) {
  if (req.user) return next();
  if (req.path.startsWith('/ajax/')) return res.status(401).json({ ok: false, error: 'Sesi berakhir, silakan login lagi.' });
  return res.redirect('/login');
}

function requireAdmin(req, res, next) {
  if (req.user?.role === 'admin') return next();
  if (req.path.startsWith('/ajax/')) return res.status(403).json({ ok: false, error: 'Khusus admin' });
  return res.redirect('/');
}

const ownDevice = async (userId, id) => {
  const d = await one('SELECT * FROM devices WHERE id=? AND user_id=?', [id, userId]);
  if (!d) throw httpError(404, 'Device tidak ditemukan');
  return d;
};

function pager(req) {
  const page = Math.max(1, Number(req.query.page) || 1);
  return { page, offset: (page - 1) * PAGE_SIZE, limit: PAGE_SIZE };
}

module.exports = function appRouter(sessionMw) {
  const r = express.Router();

  r.use('/api/v1', require('./api'));
  // Cek kesehatan sistem (tanpa data sensitif) - berguna untuk mendiagnosis instalasi
  r.get('/healthz', ah(async (req, res) => {
    const c = await migrate.check();
    const ok = c.db && !c.missing_tables.length;
    res.status(ok ? 200 : 503).json({ ok, version: cfg.VERSI, database: c.db ? 'connected' : 'disconnected', missing_tables: c.missing_tables });
  }));

  r.use(sessionMw);
  r.use(ah(loadUser));
  r.get('/docs', (req, res) => res.render('docs/index', { base: cfg.APP_URL + '/api/v1', title: 'Dokumentasi API' }));

  // ---------- Auth ----------
  const authLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 20 });

  // Instalasi baru: arahkan semua halaman ke wizard sampai akun admin dibuat
  r.use(ah(async (req, res, next) => {
    if (await setup.done() || req.path === '/setup' || req.path === '/auth/setup') return next();
    if (req.path.startsWith('/ajax/') || req.path.startsWith('/auth/')) return res.status(409).json({ ok: false, error: 'Aplikasi belum disiapkan. Buka halaman /setup.' });
    return res.redirect('/setup');
  }));

  r.get('/setup', ah(async (req, res) => {
    if (await setup.done()) return res.redirect('/');
    res.render('app/setup', { title: 'Siapkan SendWA', codeFile: setup.CODE_FILE_LABEL });
  }));

  r.get('/login', ah(async (req, res) => {
    if (req.user) return res.redirect('/');
    const p = req.session && req.session.pending2fa;
    const pending = !!(p && Date.now() - p.at < 5 * 60 * 1000);
    res.render('app/login', { title: 'Masuk', pending2fa: pending });
  }));
  async function startSession(req, userId) {
    await regenerate(req);
    req.session.userId = userId;
    await new Promise((resolve, reject) => req.session.save((e) => (e ? reject(e) : resolve())));
  }

  const pwError = (pw) => {
    if (pw.length < 8) return 'Password minimal 8 karakter';
    if (!/[A-Z]/.test(pw)) return 'Password harus punya minimal 1 huruf besar';
    if (!/[^A-Za-z0-9\s]/.test(pw)) return 'Password harus punya minimal 1 simbol, misalnya ! @ # $ %';
    return null;
  };

  r.post('/auth/setup', authLimit, ah(async (req, res) => {
    if (await setup.done()) throw httpError(409, 'Aplikasi sudah disiapkan. Silakan masuk.');
    if (!setup.checkCode(req.body.code)) throw httpError(403, 'Kode setup salah. Lihat log aplikasi atau berkas data/setup-code.txt di server.');
    const name = String(req.body.name || '').trim().slice(0, 100);
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!name) throw httpError(422, 'Nama wajib diisi');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(422, 'Email tidak valid');
    const pe = pwError(password); if (pe) throw httpError(422, pe);
    const id = await setup.createAdmin({ name, email, password });
    await startSession(req, id);
    log(id, 'setup', null, req.ip);
    res.json({ ok: true, redirect: '/devices' });
  }));

  // ---------- Verifikasi dua langkah (Google Authenticator) ----------
  const begin2fa = async (req, res, userId) => {
    req.session.pending2fa = { id: userId, at: Date.now(), tries: 0 };
    await new Promise((resolve, reject) => req.session.save((e) => (e ? reject(e) : resolve())));
    res.json({ ok: true, need2fa: true });
  };

  // Cek kode TOTP atau kode pemulihan. Mengembalikan 'totp' | 'recovery' | null
  async function checkSecondFactor(userId, input) {
    const u = await one('SELECT totp_secret, totp_enabled, totp_last_step FROM users WHERE id=?', [userId]);
    if (!u || !u.totp_secret) return null;
    const raw = String(input || '').trim();
    if (/^\s*\d[\d\s]{5,}$/.test(raw)) {
      const step = totp.verify(totp.decrypt(u.totp_secret), raw, u.totp_last_step);
      if (step === null) return null;
      const upd = await q('UPDATE users SET totp_last_step=? WHERE id=? AND totp_last_step<?', [step, userId, step]);
      return upd.affectedRows ? 'totp' : null;
    }
    const norm = totp.normRecovery(raw);
    if (norm.length !== 10) return null;
    const row = await one('SELECT id FROM user_recovery_codes WHERE user_id=? AND code_hash=? AND used_at IS NULL', [userId, totp.hashRecovery(norm)]);
    if (!row) return null;
    const upd = await q('UPDATE user_recovery_codes SET used_at=NOW() WHERE id=? AND used_at IS NULL', [row.id]);
    return upd.affectedRows ? 'recovery' : null;
  }

  r.post('/auth/2fa', authLimit, ah(async (req, res) => {
    const p = req.session.pending2fa;
    if (!p || Date.now() - p.at > 5 * 60 * 1000) { delete req.session.pending2fa; throw httpError(401, 'Sesi verifikasi habis. Silakan masuk lagi.'); }
    p.tries = (p.tries || 0) + 1;
    if (p.tries > 5) { delete req.session.pending2fa; throw httpError(429, 'Terlalu banyak percobaan. Silakan masuk lagi.'); }
    const via = await checkSecondFactor(p.id, req.body.code);
    if (!via) { await new Promise((resolve) => req.session.save(() => resolve())); throw httpError(401, 'Kode salah atau sudah kedaluwarsa'); }
    const u = await one('SELECT id, status FROM users WHERE id=?', [p.id]);
    if (!u || u.status !== 'active') throw httpError(403, 'Akun Anda dinonaktifkan. Hubungi admin.');
    await startSession(req, u.id);
    await q('UPDATE users SET last_login_at=NOW() WHERE id=?', [u.id]);
    log(u.id, via === 'recovery' ? 'login_2fa_recovery' : 'login_2fa', null, req.ip);
    res.json({ ok: true, redirect: '/' });
  }));

  r.post('/auth/2fa/cancel', ah(async (req, res) => {
    delete req.session.pending2fa;
    res.json({ ok: true });
  }));

  r.post('/auth/login', authLimit, ah(async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const u = await one('SELECT * FROM users WHERE email=?', [email]);
    if (u && !u.password_hash) throw httpError(400, 'Akun ini terdaftar lewat Google. Silakan masuk dengan tombol Google.');
    if (!u || !(await bcrypt.compare(String(req.body.password || ''), u.password_hash))) throw httpError(401, 'Email atau password salah');
    if (u.status !== 'active') throw httpError(403, 'Akun Anda dinonaktifkan. Hubungi admin.');
    if (u.totp_enabled) return begin2fa(req, res, u.id);
    await startSession(req, u.id);
    await q('UPDATE users SET last_login_at=NOW() WHERE id=?', [u.id]);
    log(u.id, 'login', null, req.ip);
    res.json({ ok: true, redirect: '/' });
  }));

  // Masuk dengan Google, hanya untuk akun yang emailnya sudah ada (Google Identity Services -> ID token)
  r.post('/auth/google', authLimit, ah(async (req, res) => {
    if (!cfg.GOOGLE_CLIENT_ID) throw httpError(503, 'Login Google belum diaktifkan oleh admin.');
    const credential = String(req.body.credential || '');
    if (credential.length < 50 || credential.length > 4096) throw httpError(422, 'Token Google tidak valid');

    let g;
    try {
      const resp = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential), { signal: AbortSignal.timeout(8000) });
      g = await resp.json();
      if (!resp.ok) g = null;
    } catch { throw httpError(502, 'Tidak bisa menghubungi Google. Coba lagi sebentar lagi.'); }
    if (!g || g.aud !== cfg.GOOGLE_CLIENT_ID || !['accounts.google.com', 'https://accounts.google.com'].includes(g.iss)
      || !(Number(g.exp) * 1000 > Date.now()) || String(g.email_verified) !== 'true' || !g.sub || !g.email) {
      throw httpError(401, 'Verifikasi akun Google gagal. Coba lagi.');
    }
    const email = String(g.email).trim().toLowerCase();
    const googleId = String(g.sub).slice(0, 40);

    let u = await one('SELECT * FROM users WHERE google_id=?', [googleId]) || await one('SELECT * FROM users WHERE email=?', [email]);
    if (!u) throw httpError(403, 'Email Google ini belum terdaftar di aplikasi. Minta admin menambahkan akun Anda.');
    {
      if (u.status !== 'active') throw httpError(403, 'Akun Anda dinonaktifkan. Hubungi admin.');
      if (u.totp_enabled) { if (!u.google_id) await q('UPDATE users SET google_id=? WHERE id=?', [googleId, u.id]); return begin2fa(req, res, u.id); }
      if (!u.google_id) await q('UPDATE users SET google_id=? WHERE id=?', [googleId, u.id]);
      await q('UPDATE users SET last_login_at=NOW() WHERE id=?', [u.id]);
    }
    await startSession(req, u.id);
    log(u.id, 'login_google', null, req.ip);
    res.json({ ok: true, redirect: '/' });
  }));

  r.post('/auth/logout', (req, res) => req.session.destroy(() => res.json({ ok: true, redirect: '/login' })));

  r.use(requireLogin);

  // Anggota tim CS hanya boleh memakai inbox (balas, ambil alih, kembalikan ke bot)
  const CS_OK = [
    ['GET', /^\/inbox$/], ['GET', /^\/ajax\/chats$/], ['GET', /^\/ajax\/chat$/], ['POST', /^\/ajax\/chat\/(read|takeover|release)$/],
    ['POST', /^\/ajax\/messages$/], ['POST', /^\/ajax\/messages\/[^/]+\/(retry|read)$/], ['GET', /^\/ajax\/messages\/[^/]+$/], ['POST', /^\/ajax\/upload$/],
    ['GET', /^\/ajax\/chat\/contact$/], ['PUT', /^\/ajax\/contacts\/[^/]+$/], ['GET', /^\/ajax\/labels$/],
  ];
  r.use((req, res, next) => {
    if (!req.user.is_cs) return next();
    if (CS_OK.some(([m, re]) => m === req.method && re.test(req.path))) return next();
    if (req.path.startsWith('/ajax/')) return res.status(403).json({ ok: false, error: 'Akun CS hanya bisa memakai menu Chat' });
    return res.redirect('/inbox');
  });

  // ---------- Halaman ----------
  r.get('/', ah(async (req, res) => {
    const uid = req.user.id;
    const devices = await q('SELECT id, name, phone_number, status FROM devices WHERE user_id=? ORDER BY created_at', [uid]);
    const t = await one(`SELECT COUNT(*) AS total, SUM(status IN ('delivered','read','played')) AS diterima, SUM(status IN ('read','played')) AS dibaca,
      SUM(status='failed') AS gagal FROM messages WHERE user_id=? AND direction='out' AND created_at >= CURDATE()`, [uid]);
    const inbox = await one("SELECT COUNT(*) AS n FROM messages WHERE user_id=? AND direction='in' AND is_read_by_us=0", [uid]);
    const rows = await q(`SELECT DATE(created_at) AS d, COUNT(*) AS total, SUM(status IN ('read','played')) AS dibaca
      FROM messages WHERE user_id=? AND direction='out' AND created_at >= CURDATE() - INTERVAL 6 DAY GROUP BY DATE(created_at)`, [uid]);
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(Date.now() + cfg.UTC_OFFSET_MS - i * 86400e3).toISOString().slice(0, 10);
      const row = rows.find((x) => String(x.d).slice(0, 10) === d);
      days.push({ d, total: Number(row?.total || 0), dibaca: Number(row?.dibaca || 0) });
    }
    const recent = await q(`SELECT id, direction, remote_jid, remote_phone, sender_name, message_type, body, status, created_at
      FROM messages WHERE user_id=? ORDER BY created_at DESC LIMIT 6`, [uid]);
    res.render('app/overview', {
      title: 'Ringkasan', subtitle: req.lang === 'en' ? `Hi ${req.user.name.split(' ')[0]}, here is your WhatsApp activity today.` : `Halo, ${req.user.name.split(' ')[0]}! Ini aktivitas WhatsApp Anda hari ini.`,
      devices, today: { total: Number(t.total || 0), diterima: Number(t.diterima || 0), dibaca: Number(t.dibaca || 0), gagal: Number(t.gagal || 0) },
      unread: Number(inbox.n || 0), days, recent,
    });
  }));

  r.get('/devices', ah(async (req, res) => {
    const devices = await q('SELECT * FROM devices WHERE user_id=? ORDER BY created_at', [req.user.id]);
    res.render('app/devices', { title: 'Device', subtitle: 'Hubungkan nomor WhatsApp dengan scan QR atau kode pairing.', devices });
  }));

  r.get('/send', ah(async (req, res) => {
    const devices = await q('SELECT id, name, phone_number, status FROM devices WHERE user_id=? ORDER BY created_at', [req.user.id]);
    res.render('app/send', { title: 'Kirim Pesan', subtitle: 'Teks, media, lokasi, tombol, dan list dalam satu tempat.', devices, preset: { to: req.query.to || '', device: req.query.device || '' } });
  }));

  r.get('/messages', ah(async (req, res) => {
    const { page, offset, limit } = pager(req);
    const where = ["m.user_id=? AND m.direction='out'"];
    const params = [req.user.id];
    if (req.query.status) { where.push('m.status=?'); params.push(req.query.status); }
    if (req.query.device) { where.push('m.device_id=?'); params.push(req.query.device); }
    if (req.query.q) { where.push('(m.remote_phone LIKE ? OR m.body LIKE ?)'); params.push(`%${req.query.q}%`, `%${req.query.q}%`); }
    const rows = await q(`SELECT m.*, d.name AS device_name FROM messages m JOIN devices d ON d.id=m.device_id
      WHERE ${where.join(' AND ')} ORDER BY m.created_at DESC LIMIT ${limit + 1} OFFSET ${offset}`, params);
    const devices = await q('SELECT id, name FROM devices WHERE user_id=? ORDER BY created_at', [req.user.id]);
    res.render('app/messages', {
      title: 'Riwayat Pesan', subtitle: 'Status centang diperbarui otomatis secara realtime.',
      rows: rows.slice(0, limit), hasNext: rows.length > limit, page, devices, filter: req.query,
    });
  }));

  r.get('/inbox', ah(async (req, res) => {
    const devices = await q('SELECT id, name, phone_number, status FROM devices WHERE user_id=? ORDER BY created_at', [req.user.id]);
    const bots = await q('SELECT device_id FROM bots WHERE user_id=? AND is_active=1', [req.user.id]);
    res.render('app/inbox', {
      title: 'Chat', subtitle: 'Balas pelanggan dari satu tempat.', devices, device: req.query.device || '', to: req.query.to || '',
      activeBots: bots.map((b) => b.device_id), me: { id: req.actor.id, name: req.actor.name, is_cs: !!req.user.is_cs },
    });
  }));

  r.get('/broadcasts', ah(async (req, res) => {
    const rows = await q(`SELECT b.*, MAX(d.name) AS device_name, COUNT(r.id) AS total,
        SUM(m.status IN ('sent','delivered','read','played')) AS terkirim,
        SUM(m.status IN ('delivered','read','played')) AS diterima,
        SUM(m.status IN ('read','played')) AS dibaca,
        SUM(r.status='failed' OR m.status='failed') AS gagal
      FROM broadcasts b JOIN devices d ON d.id=b.device_id
      LEFT JOIN broadcast_recipients r ON r.broadcast_id=b.id LEFT JOIN messages m ON m.id=r.message_id
      WHERE b.user_id=? GROUP BY b.id ORDER BY b.created_at DESC LIMIT 50`, [req.user.id]);
    const devices = await q('SELECT id, name, status FROM devices WHERE user_id=? ORDER BY created_at', [req.user.id]);
    res.render('app/broadcasts', { title: 'Broadcast', subtitle: 'Kirim ke banyak nomor dengan jeda acak dan laporan dibaca.', rows, devices, labels: await contacts.listLabels(req.user.id) });
  }));

  // ---------- Kontak & Data Masuk ----------
  r.get('/contacts', ah(async (req, res) => {
    const f = { q: String(req.query.q || ''), label: String(req.query.label || ''), status: String(req.query.status || ''), page: req.query.page };
    res.render('app/contacts', { title: 'Kontak', subtitle: 'Data pelanggan, label, dan status langganan broadcast.', f, out: await contacts.list(req.user.id, f), labels: await contacts.listLabels(req.user.id), stop: await contacts.optout(req.user.id) });
  }));
  r.get('/contacts/export', ah(async (req, res) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="kontak.csv"');
    res.send(await contacts.exportCsv(req.user.id, req.query));
  }));
  r.get('/forms', ah(async (req, res) => {
    const f = { q: String(req.query.q || ''), form: String(req.query.form || ''), status: String(req.query.status || ''), page: req.query.page };
    res.render('app/forms', { title: 'Data Masuk', subtitle: 'Isian pelanggan yang dikumpulkan bot, lengkap dengan nomor tiket.', f, out: await forms.list(req.user.id, f) });
  }));
  r.get('/forms/export', ah(async (req, res) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="data-masuk.csv"');
    res.send(await forms.exportCsv(req.user.id, req.query));
  }));
  r.patch('/ajax/forms/:id', ah(async (req, res) => { await forms.update(req.user, req.params.id, req.body || {}); res.json({ ok: true }); }));
  r.delete('/ajax/forms/:id', ah(async (req, res) => { await forms.remove(req.user.id, req.params.id); res.json({ ok: true }); }));
  r.get('/ajax/labels', ah(async (req, res) => res.json({ ok: true, labels: await contacts.listLabels(req.user.id) })));
  r.post('/ajax/labels', ah(async (req, res) => { await contacts.ensureLabel(req.user.id, req.body.name, req.body.color); res.json({ ok: true, labels: await contacts.listLabels(req.user.id) }); }));
  r.patch('/ajax/labels/:id', ah(async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 40);
    if (!name) throw httpError(422, 'Nama label wajib diisi');
    if (await one('SELECT id FROM labels WHERE user_id=? AND name=? AND id<>?', [req.user.id, name, req.params.id])) throw httpError(409, 'Label dengan nama itu sudah ada');
    await q('UPDATE labels SET name=?, color=? WHERE id=? AND user_id=?', [name, contacts.LABEL_COLORS.includes(req.body.color) ? req.body.color : 'green', req.params.id, req.user.id]);
    res.json({ ok: true, labels: await contacts.listLabels(req.user.id) });
  }));
  r.delete('/ajax/labels/:id', ah(async (req, res) => { await q('DELETE FROM labels WHERE id=? AND user_id=?', [req.params.id, req.user.id]); res.json({ ok: true, labels: await contacts.listLabels(req.user.id) }); }));
  r.post('/ajax/contacts', ah(async (req, res) => res.json({ ok: true, contact: await contacts.create(req.user.id, req.body || {}) })));
  r.post('/ajax/contacts/import', ah(async (req, res) => res.json({ ok: true, ...(await contacts.importText(req.user.id, req.body.text)) })));
  r.put('/ajax/contacts/optout', ah(async (req, res) => {
    if (req.user.is_cs) throw httpError(403, 'Akun CS hanya bisa memakai menu Chat');
    res.json({ ok: true, stop: await contacts.saveOptout(req.user.id, req.body || {}) });
  }));
  r.get('/ajax/contacts/:id', ah(async (req, res) => res.json({ ok: true, contact: await contacts.detail(req.user.id, req.params.id) })));
  r.put('/ajax/contacts/:id', ah(async (req, res) => res.json({ ok: true, contact: await contacts.save(req.user.id, req.params.id, req.body || {}) })));
  r.delete('/ajax/contacts/:id', ah(async (req, res) => { const c = await contacts.own(req.user.id, req.params.id); await q('DELETE FROM contacts WHERE id=?', [c.id]); res.json({ ok: true }); }));
  r.get('/ajax/chat/contact', ah(async (req, res) => {
    const key = String(req.query.key || '').trim().slice(0, 100);
    if (!key || key.endsWith('@g.us')) throw httpError(422, 'Grup tidak punya data kontak');
    const c = await contacts.touch(req.user.id, key, req.query.name);
    res.json({ ok: true, contact: await contacts.detail(req.user.id, c.id) });
  }));

  r.get('/auto-replies', ah(async (req, res) => {
    const rows = await q(`SELECT a.*, d.name AS device_name FROM auto_replies a JOIN devices d ON d.id=a.device_id
      WHERE d.user_id=? ORDER BY a.created_at DESC`, [req.user.id]);
    const devices = await q('SELECT id, name FROM devices WHERE user_id=? ORDER BY created_at', [req.user.id]);
    res.render('app/autoreplies', { title: 'Auto Reply', subtitle: 'Balas otomatis berdasarkan kata kunci atau tombol yang diklik.', rows, devices });
  }));

  r.get('/n8n', ah(async (req, res) => {
    res.render('app/n8n', { title: 'Connect n8n', subtitle: 'Hubungkan SendWA ke n8n tanpa menulis kode.', base: cfg.APP_URL });
  }));

  r.get('/developer', ah(async (req, res) => {
    const keys = await q('SELECT id, name, key_prefix, last_used_at, created_at FROM api_keys WHERE user_id=? AND revoked_at IS NULL ORDER BY created_at DESC', [req.user.id]);
    const hooks = await q(`SELECT w.*, d.name AS device_name,
        (SELECT http_status FROM webhook_logs l WHERE l.webhook_id=w.id ORDER BY l.created_at DESC LIMIT 1) AS last_status,
        (SELECT created_at FROM webhook_logs l WHERE l.webhook_id=w.id ORDER BY l.created_at DESC LIMIT 1) AS last_at
      FROM webhooks w JOIN devices d ON d.id=w.device_id WHERE d.user_id=? ORDER BY w.created_at DESC`, [req.user.id]);
    const devices = await q('SELECT id, name FROM devices WHERE user_id=? ORDER BY created_at', [req.user.id]);
    res.render('app/developer', { title: 'Developer', subtitle: 'API key, webhook, dan dokumentasi REST API.', keys, hooks, devices });
  }));

  // ---------- AI: penyedia, urutan model, dan log ----------
  const AI_SECTIONS = {
    providers: { title: 'AI Provider', subtitle: 'Simpan API key penyedia AI (OpenAI, Gemini, Claude, dll.) satu kali saja.' },
    models: { title: 'Konfigurasi AI', subtitle: 'Atur model dan urutan pemakaiannya.' },
    logs: { title: 'Log AI', subtitle: 'Riwayat pemanggilan AI beserta penyebab bila gagal.' },
  };
  r.get('/ai', (req, res) => res.redirect('/ai/providers'));
  r.get('/ai/:section(providers|models|logs)', requireAdmin, ah(async (req, res) => {
    const section = req.params.section;
    const data = { section, aiKinds: platformAI.KINDS, aiProviders: [], aiModels: [], logs: [], logTotal: 0, logPage: 1, logFilter: '', logSummary: null };
    if (section !== 'logs') {
      data.aiProviders = await q('SELECT p.id, p.kind, p.name, p.base_url, p.key_hint, p.is_active, (SELECT COUNT(*) FROM ai_models m WHERE m.provider_id=p.id) AS n_models FROM ai_providers p ORDER BY p.created_at');
    }
    if (section === 'models') {
      data.aiModels = await q('SELECT m.id, m.provider_id, m.model, m.label, m.sort_order, m.is_enabled, m.last_status, m.last_error, m.last_ms, m.last_used_at, p.name AS provider_name, p.kind, p.is_active AS provider_active FROM ai_models m JOIN ai_providers p ON p.id=m.provider_id ORDER BY m.sort_order, m.created_at, m.id');
    }
    if (section === 'logs') {
      const f = ['error', 'ok'].includes(req.query.s) ? req.query.s : '';
      const page = Math.max(1, parseInt(req.query.p, 10) || 1);
      const where = f ? 'WHERE l.status=?' : '';
      const args = f ? [f] : [];
      data.logFilter = f; data.logPage = page;
      data.logTotal = Number((await one(`SELECT COUNT(*) AS n FROM ai_logs l ${where}`, args)).n);
      data.logs = await q(`SELECT l.*, b.name AS bot_name FROM ai_logs l LEFT JOIN bots b ON b.id=l.bot_id ${where} ORDER BY l.created_at DESC LIMIT 50 OFFSET ${(page - 1) * 50}`, args);
      data.logSummary = await one(`SELECT COUNT(*) AS total, COALESCE(SUM(status='error'),0) AS failed,
        COALESCE(SUM(error_type IN ('expired','quota','auth')),0) AS provider_issue, COALESCE(ROUND(AVG(CASE WHEN status='ok' THEN ms END)),0) AS avg_ms
        FROM ai_logs WHERE created_at > DATE_SUB(NOW(), INTERVAL 24 HOUR)`);
    }
    res.render('app/ai', { ...AI_SECTIONS[section], assistReady: await platformAI.ready(), ...data });
  }));

  // ---------- AJAX: device ----------
  r.post('/ajax/devices', ah(async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 100);
    if (!name) throw httpError(422, 'Nama device wajib diisi');
    const id = uuid();
    await q('INSERT INTO devices (id, user_id, name) VALUES (?,?,?)', [id, req.user.id, name]);
    log(req.user.id, 'device.create', id, req.ip);
    res.json({ ok: true, id });
  }));

  r.post('/ajax/devices/:id/connect', ah(async (req, res) => {
    const d = await ownDevice(req.user.id, req.params.id);
    if (sm.isConnected(d.id)) throw httpError(409, 'Device sudah terhubung');
    const linked = await isLinked(d.id);
    let pairingPhone = null;
    if (!linked && req.body.method === 'pairing_code') {
      pairingPhone = normalizePhone(req.body.phone);
      if (pairingPhone.length < 9) throw httpError(422, 'Nomor WhatsApp tidak valid');
    }
    if (sm.get(d.id)) await sm.stop(d.id, 'Mulai ulang');
    if (!linked) await q('DELETE FROM wa_auth_state WHERE device_id=?', [d.id]);
    await sm.start(d.id, { pairingPhone });
    res.json({ ok: true, mode: linked ? 'reconnect' : (pairingPhone ? 'pairing_code' : 'qr') });
  }));

  r.post('/ajax/devices/:id/stop', ah(async (req, res) => {
    const d = await ownDevice(req.user.id, req.params.id);
    await sm.stop(d.id, 'Diputus manual');
    res.json({ ok: true });
  }));

  r.post('/ajax/devices/:id/logout', ah(async (req, res) => {
    const d = await ownDevice(req.user.id, req.params.id);
    await sm.logout(d.id);
    log(req.user.id, 'device.logout', d.id, req.ip);
    res.json({ ok: true });
  }));

  r.patch('/ajax/devices/:id', ah(async (req, res) => {
    const d = await ownDevice(req.user.id, req.params.id);
    const min = Math.min(120, Math.max(1, Number(req.body.min_delay_sec) || d.min_delay_sec));
    const max = Math.min(300, Math.max(min, Number(req.body.max_delay_sec) || d.max_delay_sec));
    const lim = (v, cur, hi) => (v === undefined || v === null || v === '' ? cur : Math.min(hi, Math.max(0, Math.floor(Number(v)) || 0)));
    await q('UPDATE devices SET name=?, min_delay_sec=?, max_delay_sec=?, auto_read_incoming=?, link_preview=?, button_mode=?, flood_chat_10min=?, flood_chat_hour=?, flood_device_hour=? WHERE id=?', [
      String(req.body.name || d.name).trim().slice(0, 100) || d.name, min, max,
      req.body.auto_read_incoming ? 1 : 0, req.body.link_preview ? 1 : 0, req.body.button_mode === 'interactive_alt' ? 'interactive_alt' : 'interactive',
      lim(req.body.flood_chat_10min, d.flood_chat_10min, 1000), lim(req.body.flood_chat_hour, d.flood_chat_hour, 5000), lim(req.body.flood_device_hour, d.flood_device_hour, 100000), d.id,
    ]);
    res.json({ ok: true });
  }));

  r.delete('/ajax/devices/:id', ah(async (req, res) => {
    const d = await ownDevice(req.user.id, req.params.id);
    if (sm.get(d.id) || d.status === 'connected') await sm.logout(d.id).catch(() => {});
    await q('DELETE FROM devices WHERE id=?', [d.id]);
    log(req.user.id, 'device.delete', d.id, req.ip);
    res.json({ ok: true });
  }));

  // ---------- AJAX: pesan ----------
  r.post('/ajax/upload', upload.single('file'), ah(async (req, res) => {
    if (!req.file) throw httpError(422, 'Pilih file terlebih dahulu');
    res.json({ ok: true, media_url: publicUrl(req.file.path), filename: req.file.originalname, mimetype: req.file.mimetype, size: req.file.size });
  }));

  r.post('/ajax/messages', ah(async (req, res) => {
    const body = req.body || {};
    if (req.user.is_cs && !['text', 'image', 'video', 'document', 'audio'].includes(body.type || 'text')) throw httpError(403, 'Akun CS hanya bisa mengirim teks dan media');
    const out = await msgSvc.createOutgoing(req.user, body, { source: 'dashboard', sentBy: req.actor.id });
    // kirim dari inbox = manusia ikut menangani, bot berhenti untuk kontak ini
    if (body.from_inbox === true) await botSvc.agentSent(req.user.id, out.device_id, out.to, req.actor.id).catch((e) => console.warn('[bot] agentSent', e.message));
    res.json({ ok: true, data: out });
  }));

  r.get('/ajax/messages/:id', ah(async (req, res) => {
    res.json({ ok: true, data: await msgSvc.getDetail(req.user.id, req.params.id) });
  }));

  r.post('/ajax/messages/:id/read', ah(async (req, res) => {
    await msgSvc.markRead(req.user.id, req.params.id);
    res.json({ ok: true });
  }));

  r.post('/ajax/messages/:id/retry', ah(async (req, res) => {
    const m = await one("SELECT * FROM messages WHERE id=? AND user_id=? AND direction='out' AND status='failed'", [req.params.id, req.user.id]);
    if (!m) throw httpError(404, 'Hanya pesan gagal yang bisa dikirim ulang');
    await q("UPDATE messages SET status='queued', error_message=NULL, created_at=NOW() WHERE id=?", [m.id]);
    require('../wa/queue').kick(m.device_id);
    res.json({ ok: true });
  }));

  // ---------- AJAX: chat (tampilan seperti WhatsApp Web) ----------
  // Satu percakapan = device + (nomor HP bila diketahui, jika tidak ID chat). Pesan @lid dan nomor HP digabung.
  r.get('/ajax/chats', ah(async (req, res) => {
    const params = [req.user.id];
    let devSql = '';
    if (req.query.device) { devSql = ' AND device_id=?'; params.push(req.query.device); }
    const groups = await q(`SELECT g.device_id, g.ck, g.unread, g.mx,
        (SELECT x.id FROM messages x WHERE x.device_id=g.device_id AND (x.remote_phone=g.ck OR x.remote_jid=g.ck) ORDER BY x.created_at DESC LIMIT 1) AS last_id,
        (SELECT x.sender_name FROM messages x WHERE x.device_id=g.device_id AND g.ck NOT LIKE '%@g.us' AND (x.remote_phone=g.ck OR x.remote_jid=g.ck)
           AND x.direction='in' AND x.sender_name IS NOT NULL ORDER BY x.created_at DESC LIMIT 1) AS name
      FROM (SELECT device_id, COALESCE(remote_phone, remote_jid) AS ck, MAX(created_at) AS mx, SUM(direction='in' AND is_read_by_us=0) AS unread
            FROM messages WHERE user_id=? AND created_at >= NOW() - INTERVAL 90 DAY${devSql}
            GROUP BY device_id, COALESCE(remote_phone, remote_jid) ORDER BY mx DESC LIMIT 150) g
      ORDER BY g.mx DESC`, params);
    const ids = groups.map((g) => g.last_id).filter(Boolean);
    const last = ids.length ? await q('SELECT id, direction, message_type, body, status, created_at FROM messages WHERE id IN (?)', [ids]) : [];
    const byId = Object.fromEntries(last.map((m) => [m.id, m]));
    const cm = await botSvc.contactMap(req.user.id);
    res.json({
      ok: true,
      data: groups.map((g) => {
        const m = byId[g.last_id] || {};
        const c = cm.get(g.device_id + '|' + g.ck);
        return {
          device_id: g.device_id, key: g.ck, is_group: g.ck.endsWith('@g.us'), name: g.name || null, unread: Number(g.unread || 0), at: g.mx,
          last: { id: m.id, direction: m.direction, type: m.message_type, text: m.body, status: m.status },
          mode: c ? c.mode : null, needs_cs: c ? !!c.needs_cs : false, assigned_to: c ? c.assigned_to : null, assigned_name: c ? c.assigned_name : null, reason: c ? c.handoff_reason : null,
        };
      }),
    });
  }));

  r.get('/ajax/chat', ah(async (req, res) => {
    const d = await ownDevice(req.user.id, req.query.device);
    const key = String(req.query.key || '').trim();
    if (!key) throw httpError(422, 'key wajib diisi');
    const jid = toJid(key) || key;
    const where = ['m.user_id=?', 'm.device_id=?', '(m.remote_phone=? OR m.remote_jid=? OR m.remote_jid=?)'];
    const params = [req.user.id, d.id, key, key, jid];
    if (req.query.before) { where.push('m.created_at < ?'); params.push(String(req.query.before).replace('T', ' ').slice(0, 19)); }
    const rows = await q(`SELECT m.id, m.direction, m.message_type, m.body, m.footer, m.media_url, m.media_filename, m.is_voice_note, m.latitude, m.longitude,
        m.location_name, m.list_button_text, m.reply_button_id, m.used_fallback, m.status, m.error_message, m.sender_name, m.created_at, m.remote_phone, m.deleted_at, m.poll_multi
      FROM messages m WHERE ${where.join(' AND ')} ORDER BY m.created_at DESC LIMIT 61`, params);
    const hasMore = rows.length > 60;
    const list = rows.slice(0, 60).reverse();
    const ids = list.filter((m) => m.message_type === 'buttons' || m.message_type === 'list').map((m) => m.id);
    const btns = ids.length ? await q('SELECT message_id, button_type AS type, label FROM message_buttons WHERE message_id IN (?) ORDER BY sort_order', [ids]) : [];
    const items = ids.length ? await q('SELECT message_id, title FROM message_list_items WHERE message_id IN (?) ORDER BY sort_order', [ids]) : [];
    const allIds = list.map((m) => m.id);
    const pollRows = allIds.length ? await q("SELECT message_id, label FROM message_poll_options WHERE message_id IN (?) ORDER BY sort_order", [allIds]) : [];
    const reactRows = allIds.length ? await q('SELECT message_id, from_me, emoji FROM message_reactions WHERE message_id IN (?) ORDER BY created_at', [allIds]) : [];
    const bc = await botSvc.contactRow(d.id, key);
    const botOn = await one('SELECT id FROM bots WHERE device_id=? AND is_active=1', [d.id]);
    const name = (await one(`SELECT sender_name FROM messages WHERE device_id=? AND direction='in' AND sender_name IS NOT NULL AND ? NOT LIKE '%@g.us'
      AND (remote_phone=? OR remote_jid=? OR remote_jid=?) ORDER BY created_at DESC LIMIT 1`, [d.id, key, key, key, jid]))?.sender_name || null;
    res.json({
      ok: true,
      chat: {
        device_id: d.id, device_name: d.name, key, name, is_group: key.endsWith('@g.us'), connected: sm.isConnected(d.id), phone: /^\d{8,15}$/.test(key) ? key : null,
        mode: bc ? bc.mode : null, needs_cs: bc ? !!bc.needs_cs : false, assigned_to: bc ? bc.assigned_to : null, assigned_name: bc ? bc.assigned_name : null, reason: bc ? bc.handoff_reason : null,
        bot_active: !!botOn,
      },
      has_more: hasMore,
      data: list.map((m) => ({
        id: m.id, direction: m.direction, type: m.message_type, text: m.body, footer: m.footer, media_url: m.media_url, filename: m.media_filename,
        ptt: !!m.is_voice_note, latitude: m.latitude, longitude: m.longitude, location_name: m.location_name, button_id: m.reply_button_id,
        used_fallback: !!m.used_fallback, status: m.status, error: m.error_message, sender: m.sender_name, created_at: m.created_at,
        list_button: m.list_button_text,
        buttons: btns.filter((b) => b.message_id === m.id).map((b) => ({ type: b.type, label: b.label })),
        list_items: items.filter((i) => i.message_id === m.id).map((i) => i.title),
        poll_options: pollRows.filter((o) => o.message_id === m.id).map((o) => o.label), poll_multi: !!m.poll_multi,
        deleted: !!m.deleted_at,
        reactions: reactRows.filter((x) => x.message_id === m.id).map((x) => ({ me: !!x.from_me, emoji: x.emoji })),
      })),
    });
  }));

  // Aksi pada pesan di Chat (hanya pemilik; akun CS tidak ada di daftar putih)
  r.post('/ajax/message/:id/react', ah(async (req, res) => {
    res.json({ ok: true, data: await msgSvc.react(req.user.id, req.params.id, req.body?.emoji) });
  }));
  r.post('/ajax/message/:id/revoke', ah(async (req, res) => {
    res.json({ ok: true, data: await msgSvc.revoke(req.user.id, req.params.id) });
  }));
  r.post('/ajax/message/:id/forward', ah(async (req, res) => {
    const to = String(req.body?.to || '').trim();
    if (!to) throw httpError(422, 'Tujuan wajib diisi');
    res.status(201).json({ ok: true, data: await msgSvc.forward(req.user, req.params.id, { to, device_id: req.body?.device_id }, { source: 'dashboard', sentBy: req.actor ? req.actor.id : null }) });
  }));

  // Buka percakapan = pesan masuk dianggap dibaca (centang biru ke pengirim bila device tersambung), seperti WhatsApp Web
  r.post('/ajax/chat/read', ah(async (req, res) => {
    const d = await ownDevice(req.user.id, req.body.device_id);
    const key = String(req.body.key || '').trim();
    if (!key) throw httpError(422, 'key wajib diisi');
    const jid = toJid(key) || key;
    const rows = await q(`SELECT id, remote_jid, wa_message_id, sender_jid FROM messages WHERE user_id=? AND device_id=? AND direction='in' AND is_read_by_us=0
      AND (remote_phone=? OR remote_jid=? OR remote_jid=?) ORDER BY created_at DESC LIMIT 200`, [req.user.id, d.id, key, key, jid]);
    if (!rows.length) return res.json({ ok: true, count: 0 });
    const sock = sm.isConnected(d.id) ? sm.get(d.id) : null;
    if (sock) {
      try {
        await sock.readMessages(rows.filter((m) => m.wa_message_id).map((m) => ({ remoteJid: m.remote_jid, id: m.wa_message_id, participant: m.sender_jid || undefined, fromMe: false })));
      } catch (e) { console.warn('[chat] gagal kirim centang biru:', e.message); }
    }
    await q('UPDATE messages SET is_read_by_us=1 WHERE id IN (?)', [rows.map((m) => m.id)]);
    res.json({ ok: true, count: rows.length });
  }));

  // ---------- AJAX: ambil alih oleh pemilik / CS ----------
  r.post('/ajax/chat/takeover', ah(async (req, res) => {
    const d = await ownDevice(req.user.id, req.body.device_id);
    const key = String(req.body.key || '').trim();
    if (!key || key.endsWith('@g.us')) throw httpError(422, 'Percakapan tidak valid');
    await botSvc.takeover(req.user.id, d.id, key, req.actor.id);
    res.json({ ok: true });
  }));

  r.post('/ajax/chat/release', ah(async (req, res) => {
    const d = await ownDevice(req.user.id, req.body.device_id);
    const key = String(req.body.key || '').trim();
    if (!key) throw httpError(422, 'Percakapan tidak valid');
    await botSvc.release(req.user.id, d.id, key, req.body.notify === true);
    res.json({ ok: true });
  }));

  // ---------- AJAX: broadcast ----------
  r.post('/ajax/broadcasts', ah(async (req, res) => {
    const out = await bcSvc.create(req.user, req.body || {});
    res.json({ ok: true, data: out });
  }));

  r.post('/ajax/broadcasts/:id/cancel', ah(async (req, res) => {
    await bcSvc.cancel(req.user.id, req.params.id);
    res.json({ ok: true });
  }));

  // ---------- AJAX: auto reply ----------
  r.post('/ajax/auto-replies', ah(async (req, res) => {
    const d = await ownDevice(req.user.id, req.body.device_id);
    const triggerType = req.body.trigger_type === 'button' ? 'button' : 'keyword';
    const keyword = String(req.body.keyword || '').trim().slice(0, 100);
    const buttonId = String(req.body.trigger_button_id || '').trim().slice(0, 100);
    const replyText = String(req.body.reply_text || '').trim();
    if (triggerType === 'keyword' && !keyword) throw httpError(422, 'Kata kunci wajib diisi');
    if (triggerType === 'button' && !buttonId) throw httpError(422, 'ID tombol wajib diisi');
    if (!replyText) throw httpError(422, 'Teks balasan wajib diisi');
    const match = ['exact', 'contains', 'starts_with'].includes(req.body.match_type) ? req.body.match_type : 'contains';
    if (req.body.reply_media_url && !isSafeMediaUrl(req.body.reply_media_url, [cfg.APP_URL])) throw httpError(422, 'URL media harus http(s) publik (bukan alamat internal)');
    await q(`INSERT INTO auto_replies (id, device_id, trigger_type, keyword, match_type, trigger_button_id, reply_text, reply_media_url, only_private_chat)
      VALUES (?,?,?,?,?,?,?,?,?)`, [uuid(), d.id, triggerType, triggerType === 'keyword' ? keyword : null, match,
      triggerType === 'button' ? buttonId : null, replyText, req.body.reply_media_url || null, req.body.only_private_chat ? 1 : 0]);
    res.json({ ok: true });
  }));

  r.patch('/ajax/auto-replies/:id', ah(async (req, res) => {
    const rule = await one('SELECT a.id FROM auto_replies a JOIN devices d ON d.id=a.device_id WHERE a.id=? AND d.user_id=?', [req.params.id, req.user.id]);
    if (!rule) throw httpError(404, 'Aturan tidak ditemukan');
    await q('UPDATE auto_replies SET is_active=? WHERE id=?', [req.body.is_active ? 1 : 0, rule.id]);
    res.json({ ok: true });
  }));

  r.delete('/ajax/auto-replies/:id', ah(async (req, res) => {
    await q('DELETE a FROM auto_replies a JOIN devices d ON d.id=a.device_id WHERE a.id=? AND d.user_id=?', [req.params.id, req.user.id]);
    res.json({ ok: true });
  }));

  // ---------- AJAX: API key & webhook ----------
  r.post('/ajax/api-keys', ah(async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 100) || 'API key';
    const key = 'wk_' + randomToken(24);
    await q('INSERT INTO api_keys (id, user_id, name, key_prefix, key_hash) VALUES (?,?,?,?,?)', [uuid(), req.user.id, name, key.slice(0, 10), sha256(key)]);
    log(req.user.id, 'apikey.create', null, req.ip);
    res.json({ ok: true, key });
  }));

  r.delete('/ajax/api-keys/:id', ah(async (req, res) => {
    await q('UPDATE api_keys SET revoked_at=NOW() WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
    res.json({ ok: true });
  }));

  r.post('/ajax/webhooks', ah(async (req, res) => {
    const d = await ownDevice(req.user.id, req.body.device_id);
    const url = String(req.body.url || '').trim();
    if (!isSafeWebhookUrl(url)) throw httpError(422, 'URL webhook tidak valid (harus http/https publik)');
    await require('../utils/safeUrl').assertPublicUrl(url).catch(() => { throw httpError(422, 'URL webhook tidak valid (harus http/https publik)'); });
    const secret = randomToken(18);
    await q('INSERT INTO webhooks (id, device_id, url, secret, on_message_in, on_message_status, on_connection) VALUES (?,?,?,?,?,?,?)',
      [uuid(), d.id, url.slice(0, 500), secret, req.body.on_message_in ? 1 : 0, req.body.on_message_status ? 1 : 0, req.body.on_connection ? 1 : 0]);
    res.json({ ok: true, secret });
  }));

  r.post('/ajax/webhooks/:id/test', ah(async (req, res) => {
    const h = await one('SELECT w.* FROM webhooks w JOIN devices d ON d.id=w.device_id WHERE w.id=? AND d.user_id=?', [req.params.id, req.user.id]);
    if (!h) throw httpError(404, 'Webhook tidak ditemukan');
    const result = await webhook.test(h);
    if (result.error) throw httpError(502, 'Webhook gagal: ' + result.error);
    res.json({ ok: true, status: result.status });
  }));

  r.delete('/ajax/webhooks/:id', ah(async (req, res) => {
    await q('DELETE w FROM webhooks w JOIN devices d ON d.id=w.device_id WHERE w.id=? AND d.user_id=?', [req.params.id, req.user.id]);
    res.json({ ok: true });
  }));

  // ---------- Pengaturan akun & verifikasi dua langkah ----------
  const twoFaLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 30 });
  const makeRecoveryCodes = async (userId) => {
    await q('DELETE FROM user_recovery_codes WHERE user_id=?', [userId]);
    const codes = [];
    for (let i = 0; i < 8; i++) {
      const c = totp.newRecoveryCode();
      codes.push(c);
      await q('INSERT INTO user_recovery_codes (id, user_id, code_hash) VALUES (?,?,?)', [uuid(), userId, totp.hashRecovery(c)]);
    }
    return codes;
  };

  r.get('/settings', ah(async (req, res) => {
    const me = await one('SELECT id, name, email, google_id, password_hash IS NOT NULL AS has_password, totp_enabled, last_login_at, created_at FROM users WHERE id=?', [req.user.id]);
    const rc = await one('SELECT COUNT(*) AS n FROM user_recovery_codes WHERE user_id=? AND used_at IS NULL', [req.user.id]);
    res.render('app/settings', { title: 'Pengaturan', subtitle: 'Kelola akun dan keamanan login Anda.', me, recoveryLeft: Number(rc?.n || 0) });
  }));

  r.patch('/ajax/account', twoFaLimit, ah(async (req, res) => {
    const me = await one('SELECT id, name, password_hash FROM users WHERE id=?', [req.user.id]);
    const name = String(req.body.name ?? me.name).trim().slice(0, 100);
    if (!name) throw httpError(422, 'Nama wajib diisi');
    const next = String(req.body.new_password || '');
    if (next) {
      if (me.password_hash && !(await bcrypt.compare(String(req.body.current_password || ''), me.password_hash))) throw httpError(422, 'Password saat ini salah');
      const pe = pwError(next); if (pe) throw httpError(422, pe);
      await q('UPDATE users SET password_hash=? WHERE id=?', [await bcrypt.hash(next, 10), me.id]);
      await q('DELETE FROM sessions WHERE session_id<>? AND data LIKE ?', [req.sessionID, `%"userId":"${me.id}"%`]).catch(() => {});
      log(me.id, 'password_change', null, req.ip);
    }
    await q('UPDATE users SET name=? WHERE id=?', [name, me.id]);
    res.json({ ok: true });
  }));

  r.post('/ajax/2fa/setup', twoFaLimit, ah(async (req, res) => {
    const me = await one('SELECT totp_enabled FROM users WHERE id=?', [req.user.id]);
    if (me.totp_enabled) throw httpError(409, 'Verifikasi dua langkah sudah aktif');
    const secret = totp.generateSecret();
    await q('UPDATE users SET totp_secret=?, totp_last_step=0 WHERE id=?', [totp.encrypt(secret), req.user.id]);
    const uri = totp.otpauth(secret, req.user.email);
    const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
    res.json({ ok: true, secret, qr });
  }));

  r.post('/ajax/2fa/enable', twoFaLimit, ah(async (req, res) => {
    const me = await one('SELECT totp_secret, totp_enabled, totp_last_step FROM users WHERE id=?', [req.user.id]);
    if (me.totp_enabled) throw httpError(409, 'Verifikasi dua langkah sudah aktif');
    if (!me.totp_secret) throw httpError(422, 'Mulai dari awal: buat kode QR terlebih dahulu');
    const step = totp.verify(totp.decrypt(me.totp_secret), req.body.code, 0);
    if (step === null) throw httpError(422, 'Kode salah. Pastikan jam HP Anda akurat lalu coba lagi.');
    await q('UPDATE users SET totp_enabled=1, totp_last_step=? WHERE id=?', [step, req.user.id]);
    const codes = await makeRecoveryCodes(req.user.id);
    log(req.user.id, '2fa_enable', null, req.ip);
    res.json({ ok: true, codes });
  }));

  r.post('/ajax/2fa/disable', twoFaLimit, ah(async (req, res) => {
    const me = await one('SELECT totp_enabled FROM users WHERE id=?', [req.user.id]);
    if (!me.totp_enabled) throw httpError(409, 'Verifikasi dua langkah belum aktif');
    if (!(await checkSecondFactor(req.user.id, req.body.code))) throw httpError(422, 'Kode salah');
    await q('UPDATE users SET totp_enabled=0, totp_secret=NULL, totp_last_step=0 WHERE id=?', [req.user.id]);
    await q('DELETE FROM user_recovery_codes WHERE user_id=?', [req.user.id]);
    log(req.user.id, '2fa_disable', null, req.ip);
    res.json({ ok: true });
  }));

  r.post('/ajax/2fa/recovery', twoFaLimit, ah(async (req, res) => {
    const me = await one('SELECT totp_enabled FROM users WHERE id=?', [req.user.id]);
    if (!me.totp_enabled) throw httpError(409, 'Verifikasi dua langkah belum aktif');
    if (!(await checkSecondFactor(req.user.id, req.body.code))) throw httpError(422, 'Kode salah');
    const codes = await makeRecoveryCodes(req.user.id);
    log(req.user.id, '2fa_recovery_regen', null, req.ip);
    res.json({ ok: true, codes });
  }));

  // ---------- Grup & Community ----------
  r.get('/groups', ah(async (req, res) => {
    const devices = await q("SELECT id, name, phone_number, status FROM devices WHERE user_id=? ORDER BY created_at", [req.user.id]);
    const devId = devices.find((d) => d.id === req.query.device)?.id || (devices.find((d) => d.status === 'connected') || devices[0] || {}).id || '';
    res.render('app/groups', { title: 'Grup & Community', subtitle: 'Buat dan kelola grup WhatsApp dari satu tempat.', devices, devId });
  }));

  // Satu pintu untuk semua operasi grup: { device_id, ...argumen }
  const grpCreateLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 20, key: (req) => 'g:' + req.user.id });
  const GROUP_OPS = {
    list: (u, b) => groupSvc.list(u, b.device_id, { fresh: !!b.fresh }),
    get: (u, b) => groupSvc.get(u, b.device_id, b.id),
    create: (u, b) => groupSvc.create(u, b.device_id, b),
    participants: (u, b) => groupSvc.participants(u, b.device_id, b.id, b.action, b.participants),
    update: (u, b) => groupSvc.update(u, b.device_id, b.id, b),
    invite: (u, b) => groupSvc.invite(u, b.device_id, b.id, { revoke: !!b.revoke }),
    join: (u, b) => groupSvc.join(u, b.device_id, b.code),
    leave: (u, b) => groupSvc.leave(u, b.device_id, b.id),
    requests: (u, b) => groupSvc.requests(u, b.device_id, b.id, b.action, b.participants),
    communities: (u, b) => groupSvc.communities(u, b.device_id),
    community: (u, b) => groupSvc.communityGet(u, b.device_id, b.id),
    community_create: (u, b) => groupSvc.communityCreate(u, b.device_id, b),
    community_group: (u, b) => groupSvc.communityCreateGroup(u, b.device_id, b.id, b),
    community_link: (u, b) => groupSvc.communityLink(u, b.device_id, b.id, b.group_id, !!b.unlink),
    community_participants: (u, b) => groupSvc.communityParticipants(u, b.device_id, b.id, b.action, b.participants),
    community_leave: (u, b) => groupSvc.communityLeave(u, b.device_id, b.id),
    community_update: (u, b) => groupSvc.communityUpdate(u, b.device_id, b.id, b),
    community_join: (u, b) => groupSvc.communityJoin(u, b.device_id, b.code),
  };
  r.post('/ajax/groups/:op', (req, res, next) => (/^(create|community_create|community_group)$/.test(req.params.op) ? grpCreateLimit(req, res, next) : next()),
    ah(async (req, res) => {
      const fn = GROUP_OPS[req.params.op];
      if (!fn) throw httpError(404, 'Operasi tidak dikenal');
      const d = await ownDevice(req.user.id, req.body?.device_id);
      res.json({ ok: true, data: await fn(req.user, { ...req.body, device_id: d.id }) });
    }));

  r.get('/team', ah(async (req, res) => {
    const members = await q(`SELECT u.id, u.name, u.email, u.status, u.last_login_at, u.created_at,
        (SELECT COUNT(*) FROM bot_contacts c WHERE c.assigned_to=u.id AND c.mode='human') AS handling
      FROM users u WHERE u.owner_id=? AND u.role='cs' ORDER BY u.created_at`, [req.user.id]);
    res.render('app/team', { title: 'Tim CS', subtitle: 'Undang anggota CS untuk membalas pelanggan dari menu Chat.', members });
  }));

  r.post('/ajax/team', ah(async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 100);
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!name) throw httpError(422, 'Nama wajib diisi');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(422, 'Email tidak valid');
    const pe = pwError(password); if (pe) throw httpError(422, pe);
    if (await one('SELECT id FROM users WHERE email=?', [email])) throw httpError(409, 'Email sudah terdaftar di sistem. Gunakan email lain.');
    const id = uuid();
    await q("INSERT INTO users (id, name, email, password_hash, role, owner_id, status) VALUES (?,?,?,?,'cs',?,'active')", [id, name, email, await bcrypt.hash(password, 10), req.user.id]);
    log(req.user.id, 'team.create', id, req.ip);
    res.json({ ok: true, id });
  }));

  const ownMember = async (ownerId, id) => {
    const m = await one("SELECT * FROM users WHERE id=? AND owner_id=? AND role='cs'", [id, ownerId]);
    if (!m) throw httpError(404, 'Anggota CS tidak ditemukan');
    return m;
  };

  r.patch('/ajax/team/:id', ah(async (req, res) => {
    const m = await ownMember(req.user.id, req.params.id);
    const sets = []; const vals = [];
    if (req.body.name !== undefined) { const n = String(req.body.name).trim().slice(0, 100); if (!n) throw httpError(422, 'Nama wajib diisi'); sets.push('name=?'); vals.push(n); }
    if (req.body.status !== undefined) { if (!['active', 'suspended'].includes(req.body.status)) throw httpError(422, 'Status tidak valid'); sets.push('status=?'); vals.push(req.body.status); }
    if (req.body.password) {
      const pe = pwError(String(req.body.password)); if (pe) throw httpError(422, pe);
      sets.push('password_hash=?'); vals.push(await bcrypt.hash(String(req.body.password), 10));
    }
    if (!sets.length) return res.json({ ok: true });
    await q(`UPDATE users SET ${sets.join(', ')} WHERE id=?`, [...vals, m.id]);
    if (req.body.status === 'suspended' || req.body.password) await q('DELETE FROM sessions WHERE data LIKE ?', [`%"userId":"${m.id}"%`]).catch(() => {});
    log(req.user.id, 'team.update', m.id, req.ip);
    res.json({ ok: true });
  }));

  r.delete('/ajax/team/:id', ah(async (req, res) => {
    const m = await ownMember(req.user.id, req.params.id);
    await q('DELETE FROM sessions WHERE data LIKE ?', [`%"userId":"${m.id}"%`]).catch(() => {});
    await q('DELETE FROM users WHERE id=?', [m.id]);
    log(req.user.id, 'team.delete', m.id, req.ip);
    res.json({ ok: true });
  }));

  // ---------- Bot (alur kanvas + AI) ----------
  const ownBot = async (userId, id) => {
    const b = await one('SELECT * FROM bots WHERE id=? AND user_id=?', [id, userId]);
    if (!b) throw httpError(404, 'Bot tidak ditemukan');
    return b;
  };
  const publicBot = (b) => {
    return { ...b };
  };
  const publicModel = (m) => ({ id: m.id, label: m.label || '', provider: m.provider, model: m.model, is_enabled: !!m.is_enabled, last_status: m.last_status, last_error: m.last_error || '', last_used_at: m.last_used_at || null });

  // ---------- Sumber data (Google Sheets / link) untuk AI ----------
  r.get('/sumber-data', ah(async (req, res) => {
    const conn = await dsSvc.connectionOf(req.user.id);
    const bots = await q('SELECT DISTINCT b.id, b.name, d.name AS device_name, n.ai_source_id FROM bot_nodes n JOIN bots b ON b.id=n.bot_id JOIN devices d ON d.id=b.device_id WHERE b.user_id=? AND n.ai_source_id IS NOT NULL', [req.user.id]);
    const flash = req.session.dsFlash; delete req.session.dsFlash;
    res.render('app/datasources', {
      title: 'Sumber Data', subtitle: 'Hubungkan spreadsheet agar AI menjawab harga dan stok dari data terbaru.',
      css: [], google_on: dsSvc.enabled(), picker_on: dsSvc.pickerReady(), conn: conn ? { email: conn.google_email, since: conn.created_at } : null,
      sources: await dsSvc.listFor(req.user.id), bots, flash: flash || null, redirect_uri: cfg.APP_URL + '/oauth/google/callback',
    });
  }));

  r.get('/oauth/google/start', ah(async (req, res) => {
    if (!dsSvc.enabled()) throw httpError(503, 'Hubungkan Google belum diaktifkan oleh admin.');
    const state = dsSvc.newState();
    req.session.gState = state;
    await new Promise((ok) => req.session.save(ok));
    res.redirect(dsSvc.authUrl(state));
  }));

  r.get('/oauth/google/callback', ah(async (req, res) => {
    const fail = (m) => { req.session.dsFlash = { ok: false, msg: m }; return res.redirect('/sumber-data'); };
    const state = req.session.gState; delete req.session.gState;
    if (req.query.error) return fail(req.query.error === 'access_denied' ? 'Anda membatalkan izin Google.' : 'Google menolak: ' + String(req.query.error).slice(0, 80));
    if (!state || state !== req.query.state || !req.query.code) return fail('Sesi otorisasi tidak valid. Coba hubungkan lagi.');
    try {
      await dsSvc.connect(req.user.id, String(req.query.code));
      log(req.user.id, 'google_connect', null, req.ip);
      req.session.dsFlash = { ok: true, msg: 'Akun Google terhubung. Sekarang pilih spreadsheet Anda.' };
      res.redirect('/sumber-data');
    } catch (e) { fail(e.message || 'Gagal menghubungkan Google'); }
  }));

  r.post('/ajax/google/disconnect', ah(async (req, res) => {
    await dsSvc.disconnect(req.user.id);
    log(req.user.id, 'google_disconnect', null, req.ip);
    res.json({ ok: true });
  }));
  r.get('/ajax/google/picker', ah(async (req, res) => {
    if (!dsSvc.pickerReady()) throw httpError(503, 'Google Picker belum dikonfigurasi admin (API key dan nomor project).');
    res.json({ ok: true, ...(await dsSvc.pickerConfig(req.user.id)) });
  }));
  r.post('/ajax/datasource/google', ah(async (req, res) => {
    res.status(201).json({ ok: true, ...(await dsSvc.createGoogle(req.user.id, { file_id: String(req.body.file_id || ''), name: req.body.name, sheet_title: req.body.sheet_title })) });
  }));
  r.post('/ajax/datasource/link', ah(async (req, res) => {
    res.status(201).json({ ok: true, ...(await dsSvc.createLink(req.user.id, { url: req.body.url, name: req.body.name })) });
  }));
  r.get('/ajax/datasource/:id/tabs', ah(async (req, res) => {
    const s = await dsSvc.own(req.user.id, req.params.id);
    if (s.kind !== 'google_sheet') return res.json({ ok: true, tabs: [] });
    const info = await dsSvc.listTabs(req.user.id, s.spreadsheet_id).catch((e) => { throw httpError(422, e.message); });
    res.json({ ok: true, tabs: info.tabs });
  }));
  r.patch('/ajax/datasource/:id', ah(async (req, res) => {
    res.json({ ok: true, source: await dsSvc.update(req.user.id, req.params.id, req.body || {}) });
  }));
  r.delete('/ajax/datasource/:id', ah(async (req, res) => {
    const s = await dsSvc.own(req.user.id, req.params.id);
    await dsSvc.remove(req.user.id, s.id);
    res.json({ ok: true });
  }));
  r.post('/ajax/datasource/:id/test', ah(async (req, res) => {
    res.json({ ok: true, ...(await dsSvc.test(req.user.id, req.params.id)) });
  }));

  r.get('/bot', ah(async (req, res) => {
    const devices = await q('SELECT id, name, phone_number, status FROM devices WHERE user_id=? ORDER BY created_at', [req.user.id]);
    const devId = devices.find((d) => d.id === req.query.device) ? req.query.device : (devices[0] && devices[0].id) || null;
    let bot = null; let graph = null;
    if (devId) {
      bot = await one('SELECT * FROM bots WHERE device_id=?', [devId]);
      if (bot) graph = await botSvc.graphOf(bot);
    }
    res.render('app/bot', {
      title: 'Bot', subtitle: 'Susun alur balasan seperti n8n. Jika tidak ada aturan yang cocok, baru AI yang menjawab.',
      css: ['bot'], devices, devId, bot: bot ? publicBot(bot) : null, graph, providers: aiSvc.PROVIDERS, docs: aiSvc.DOCS, maxModels: aiSvc.MAX_MODELS,
      testNumbers: bot ? (await q('SELECT phone FROM bot_test_numbers WHERE bot_id=? ORDER BY created_at, phone', [bot.id])).map((r) => r.phone).join(', ') : '',
      models: bot ? (await aiSvc.modelsOf(bot.id)).map(publicModel) : [], sources: await dsSvc.listFor(req.user.id), extra: Object.fromEntries(Object.entries(require('../services/botFields').EXTRA).map(([k, v]) => [k, v.def])), labels: await contacts.listLabels(req.user.id),
    });
  }));

  r.post('/ajax/bot', ah(async (req, res) => {
    const d = await ownDevice(req.user.id, req.body.device_id);
    if (await one('SELECT id FROM bots WHERE device_id=?', [d.id])) throw httpError(409, 'Device ini sudah punya bot');
    const bot = await botSvc.createBot(req.user, d, req.lang);
    res.json({ ok: true, id: bot.id });
  }));

  r.put('/ajax/bot/:id/graph', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    const out = await botSvc.saveGraph(bot, req.body);
    res.json({ ok: true, ...out });
  }));

  // Ekspor / impor alur bot (JSON portabel, bisa dibuat oleh AI)
  r.get('/ajax/bot/:id/export', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    const data = await require('../services/botPortable').exportFlow(bot);
    const fn = ('alur-bot-' + (String(bot.name || 'bot').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'bot')).slice(0, 60) + '.json';
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="' + fn + '"');
    res.send(JSON.stringify(data, null, 2));
  }));
  r.get('/ajax/bot-ai-prompt', ah(async (req, res) => {
    res.json({ ok: true, prompt: require('../services/botPortable').AI_PROMPT });
  }));
  r.post('/ajax/bot/:id/import', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    const out = await require('../services/botPortable').importFlow(bot, req.body && req.body.json, req.lang);
    res.json({ ok: true, ...out });
  }));

  // Templat, riwayat versi, dan statistik: hasilnya dimuat ke kanvas, baru tersimpan saat pengguna menekan Simpan
  const portableGraph = (flow, lang) => {
    const { gNodes, gEdges } = require('../services/botPortable').portableToGraph(flow, lang);
    const g = botSvc.normalizeGraph({ nodes: gNodes, edges: gEdges });
    return { nodes: g.nodes.map((n) => botAssist.fullNode({ ...n, type: n.node_type, x: n.pos_x, y: n.pos_y })), edges: g.edges.map((e) => ({ id: e.id, from: e.from_node_id, to: e.to_node_id, match_type: e.match_type, match_value: e.match_value || '' })) };
  };
  r.get('/ajax/bot-templates', (req, res) => res.json({ ok: true, templates: require('../services/botTemplates').list(req.lang) }));
  r.get('/ajax/bot-templates/:tid', ah(async (req, res) => {
    const flow = require('../services/botTemplates').get(req.lang, req.params.tid);
    if (!flow) throw httpError(404, 'Templat tidak ditemukan');
    res.json({ ok: true, graph: portableGraph(flow, req.lang) });
  }));
  r.get('/ajax/bot/:id/versions', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    res.json({ ok: true, versions: require('../services/botVersions').list(bot.id) });
  }));
  r.get('/ajax/bot/:id/versions/:v', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    res.json({ ok: true, graph: portableGraph(require('../services/botVersions').read(bot.id, req.params.v), req.lang) });
  }));
  r.get('/ajax/bot/:id/stats', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    res.json({ ok: true, visits: await botSvc.stats(bot, req.query.days) });
  }));

  r.post('/ajax/bot/:id/check', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    res.json({ ok: true, issues: await botSvc.checkGraph(bot, req.body.graph) });
  }));

  r.patch('/ajax/bot/:id/settings', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    const b = req.body || {};
    const sets = []; const vals = [];
    const put = (col, v) => { sets.push(col + '=?'); vals.push(v); };
    const txt = (k, max, col = k) => { if (b[k] !== undefined) put(col, String(b[k] ?? '').slice(0, max).trim() || null); };
    const rng = (k, lo, hi) => { if (b[k] !== undefined) { const n = parseInt(b[k], 10); if (!Number.isFinite(n) || n < lo || n > hi) throw httpError(422, `Nilai ${k} harus antara ${lo} dan ${hi}`); put(k, n); } };
    if (b.name !== undefined) { const n = String(b.name).trim().slice(0, 80); if (!n) throw httpError(422, 'Nama bot wajib diisi'); put('name', n); }
    if (b.bot_name !== undefined) { const n = String(b.bot_name).trim().slice(0, 60); if (!n) throw httpError(422, 'Nama asisten wajib diisi'); put('bot_name', n); }
    if (b.fallback_mode !== undefined) { if (!['ai', 'repeat', 'text'].includes(b.fallback_mode)) throw httpError(422, 'Pilihan fallback tidak valid'); put('fallback_mode', b.fallback_mode); }
    txt('fallback_text', 500); txt('handoff_text', 500); txt('release_text', 500);
    rng('miss_limit', 0, 20); rng('idle_minutes', 1, 1440); rng('human_return_hours', 0, 168);
    // Mode tes: bot hanya membalas nomor yang didaftarkan (pisahkan dengan koma)
    let testPhones = null;
    if (b.test_numbers !== undefined) {
      const parts = String(b.test_numbers || '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
      const bad = []; const seen = new Set();
      for (const raw of parts) {
        const d = normalizePhone(raw);
        if (!/^\d{9,15}$/.test(d)) bad.push(raw.slice(0, 20)); else seen.add(d);
      }
      if (bad.length) throw httpError(422, 'Nomor tidak valid: ' + bad.slice(0, 3).join(', ') + '. Contoh: 081234567890, 6281298765432');
      if (seen.size > 20) throw httpError(422, 'Maksimal 20 nomor tes');
      testPhones = [...seen];
    }
    if (b.humanize !== undefined) put('humanize', b.humanize === true || b.humanize === 1 || b.humanize === '1' ? 1 : 0);
    if (b.test_mode !== undefined) put('test_mode', b.test_mode === true || b.test_mode === 1 || b.test_mode === '1' ? 1 : 0);
    const testOn = b.test_mode !== undefined ? (b.test_mode === true || b.test_mode === 1 || b.test_mode === '1') : !!bot.test_mode;
    const testCount = testPhones !== null ? testPhones.length : Number((await one('SELECT COUNT(*) AS n FROM bot_test_numbers WHERE bot_id=?', [bot.id])).n);
    if (testOn && !testCount) throw httpError(422, 'Mode tes butuh minimal satu nomor WhatsApp');
    if (testPhones !== null) {
      await q('DELETE FROM bot_test_numbers WHERE bot_id=?', [bot.id]);
      for (const ph of testPhones) await q('INSERT INTO bot_test_numbers (id, bot_id, phone) VALUES (?,?,?)', [uuid(), bot.id, ph]);
    }
    if (!sets.length) { botSvc.invalidate(bot.device_id); return res.json({ ok: true }); }
    await q(`UPDATE bots SET ${sets.join(', ')} WHERE id=?`, [...vals, bot.id]);
    botSvc.invalidate(bot.device_id);
    res.json({ ok: true, bot: publicBot(await one('SELECT * FROM bots WHERE id=?', [bot.id])) });
  }));

  // Aktif / nonaktifkan bot (hanya bila alur tidak punya kesalahan)
  r.post('/ajax/bot/:id/active', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    const on = req.body.active === true;
    if (on) {
      const issues = botSvc.analyze(await botSvc.loadCfg(bot)).filter((i) => i.level === 'error');
      if (issues.length) throw httpError(422, 'Bot belum bisa diaktifkan: ' + issues.slice(0, 3).map((i) => i.text).join('; ') + (issues.length > 3 ? ` (+${issues.length - 3} lainnya)` : ''));
    }
    await q('UPDATE bots SET is_active=? WHERE id=?', [on ? 1 : 0, bot.id]);
    botSvc.invalidate(bot.device_id);
    res.json({ ok: true, active: on });
  }));

  // ---------- Daftar model AI (urut; bila model 1 gagal, dicoba model 2, dst.) ----------
  const cleanModel = (b, forUpdate) => {
    const out = {};
    if (b.provider !== undefined || !forUpdate) {
      if (!aiSvc.PROVIDERS[b.provider]) throw httpError(422, 'Pilih penyedia AI');
      out.provider = b.provider;
    }
    if (b.model !== undefined || !forUpdate) {
      const m = String(b.model || '').trim();
      if (!m || m.length > 80 || /\s/.test(m)) throw httpError(422, 'Nama model wajib diisi (tanpa spasi, maks. 80 karakter)');
      out.model = m;
    }
    if (b.label !== undefined) out.label = String(b.label || '').trim().slice(0, 80) || null;
    if (typeof b.key === 'string' && b.key.trim()) {
      const k = b.key.trim();
      if (k.length < 10 || k.length > 400 || /\s/.test(k)) throw httpError(422, 'Format API key tidak valid');
      out.api_key_enc = aiSvc.encryptKey(k);
    } else if (!forUpdate) throw httpError(422, 'API key wajib diisi');
    if (b.is_enabled !== undefined) out.is_enabled = b.is_enabled === true || b.is_enabled === 1 ? 1 : 0;
    return out;
  };
  const ownModel = async (bot, id) => {
    const m = await one('SELECT * FROM bot_ai_models WHERE id=? AND bot_id=?', [id, bot.id]);
    if (!m) throw httpError(404, 'Model AI tidak ditemukan');
    return m;
  };
  const modelsJson = async (bot) => {
    botSvc.invalidate(bot.device_id);
    return { ok: true, models: (await aiSvc.modelsOf(bot.id)).map(publicModel) };
  };

  r.post('/ajax/bot/:id/ai-models', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    const cur = await aiSvc.modelsOf(bot.id);
    if (cur.length >= aiSvc.MAX_MODELS) throw httpError(422, `Maksimal ${aiSvc.MAX_MODELS} model AI per bot`);
    const d = cleanModel(req.body || {}, false);
    const next = cur.length ? Math.max(...cur.map((m) => Number(m.sort_order))) + 1 : 0;
    await q('INSERT INTO bot_ai_models (id, bot_id, sort_order, label, provider, model, api_key_enc, is_enabled) VALUES (?,?,?,?,?,?,?,1)',
      [uuid(), bot.id, next, d.label || null, d.provider, d.model, d.api_key_enc]);
    res.json(await modelsJson(bot));
  }));

  r.patch('/ajax/bot/:id/ai-models/:mid', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    const m = await ownModel(bot, req.params.mid);
    const d = cleanModel(req.body || {}, true);
    const sets = Object.keys(d);
    if (sets.length) await q(`UPDATE bot_ai_models SET ${sets.map((k) => k + '=?').join(', ')}, last_status='new', last_error=NULL WHERE id=?`, [...sets.map((k) => d[k]), m.id]);
    res.json(await modelsJson(bot));
  }));

  r.delete('/ajax/bot/:id/ai-models/:mid', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    const m = await ownModel(bot, req.params.mid);
    await q('DELETE FROM bot_ai_models WHERE id=?', [m.id]);
    res.json(await modelsJson(bot));
  }));

  r.post('/ajax/bot/:id/ai-models-order', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    const ids = Array.isArray(req.body.ids) ? req.body.ids.map(String) : [];
    const cur = await aiSvc.modelsOf(bot.id);
    if (ids.length !== cur.length || !cur.every((m) => ids.includes(m.id))) throw httpError(422, 'Urutan tidak valid, muat ulang halaman');
    for (let i = 0; i < ids.length; i++) await q('UPDATE bot_ai_models SET sort_order=? WHERE id=? AND bot_id=?', [i, ids[i], bot.id]);
    res.json(await modelsJson(bot));
  }));

  // Tes koneksi: key yang baru diketik, atau model tersimpan (model_id)
  r.post('/ajax/bot/:id/ai-test', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    let provider = req.body.provider; let model = String(req.body.model || '').trim().slice(0, 80); let key = String(req.body.key || '').trim();
    if (req.body.model_id) {
      const m = await ownModel(bot, String(req.body.model_id));
      provider = provider || m.provider; model = model || m.model; key = key || aiSvc.decryptKey(m.api_key_enc);
    }
    if (!aiSvc.PROVIDERS[provider]) throw httpError(422, 'Pilih penyedia AI');
    if (!key) throw httpError(422, 'Isi API key terlebih dahulu');
    try {
      const text = await aiSvc.test({ provider, model: model || undefined, key });
      res.json({ ok: true, reply: String(text).slice(0, 80) });
    } catch (e) { throw httpError(422, 'Tes gagal: ' + String(e.message || e).slice(0, 180)); }
  }));


  // ---------- AJAX: AI Provider, model, dan urutannya ----------
  const aiProviderBody = (b, isNew) => {
    const kind = String(b.kind || '');
    if (!platformAI.KINDS[kind]) throw httpError(422, 'Jenis penyedia tidak dikenal');
    const name = String(b.name || '').trim().slice(0, 80) || platformAI.KINDS[kind].label;
    let base = String(b.base_url || '').trim().replace(/\/+$/, '').slice(0, 200);
    if (kind === 'compat') {
      if (!/^https?:\/\/[^\s]+$/i.test(base)) throw httpError(422, 'Base URL wajib diisi dan diawali http:// atau https:// (contoh: https://openrouter.ai/api/v1)');
    } else base = '';
    const key = String(b.api_key || '').trim();
    if (isNew && !key) throw httpError(422, 'API key wajib diisi');
    if (key.length > 500 || /\s/.test(key)) throw httpError(422, 'API key tidak valid (tidak boleh ada spasi)');
    return { kind, name, base: base || null, key, active: b.is_active === false || b.is_active === 0 ? 0 : 1 };
  };
  r.post('/ajax/ai/providers', requireAdmin, ah(async (req, res) => {
    const p = aiProviderBody(req.body, true);
    const id = uuid();
    await q('INSERT INTO ai_providers (id, kind, name, base_url, api_key_enc, key_hint, is_active) VALUES (?,?,?,?,?,?,?)', [id, p.kind, p.name, p.base, aiSvc.encryptKey(p.key), p.key.slice(-4), p.active]);
    log(req.user.id, 'ai_provider_add', id, req.ip);
    res.json({ ok: true, id });
  }));
  r.patch('/ajax/ai/providers/:id', requireAdmin, ah(async (req, res) => {
    const cur = await one('SELECT * FROM ai_providers WHERE id=?', [req.params.id]);
    if (!cur) throw httpError(404, 'AI Provider tidak ditemukan');
    const p = aiProviderBody({ ...req.body, kind: cur.kind }, false);
    if (p.key) await q('UPDATE ai_providers SET name=?, base_url=?, api_key_enc=?, key_hint=?, is_active=? WHERE id=?', [p.name, p.base, aiSvc.encryptKey(p.key), p.key.slice(-4), p.active, cur.id]);
    else await q('UPDATE ai_providers SET name=?, base_url=?, is_active=? WHERE id=?', [p.name, p.base, p.active, cur.id]);
    log(req.user.id, 'ai_provider_edit', cur.id, req.ip);
    res.json({ ok: true });
  }));
  r.delete('/ajax/ai/providers/:id', requireAdmin, ah(async (req, res) => {
    await q('DELETE FROM ai_providers WHERE id=?', [req.params.id]);   // model ikut terhapus (FK cascade)
    log(req.user.id, 'ai_provider_del', req.params.id, req.ip);
    res.json({ ok: true });
  }));
  // tambah satu atau beberapa model sekaligus (dipisah baris / koma) memakai API key provider yang sama
  r.post('/ajax/ai/models', requireAdmin, ah(async (req, res) => {
    const prov = await one('SELECT id FROM ai_providers WHERE id=?', [req.body.provider_id]);
    if (!prov) throw httpError(422, 'Pilih AI Provider dulu');
    const names = [...new Set(String(req.body.models || '').split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean))];
    if (!names.length) throw httpError(422, 'Tulis minimal satu nama model');
    if (names.length > 20) throw httpError(422, 'Maksimal 20 model sekali tambah');
    if (names.some((x) => x.length > 100 || /\s/.test(x))) throw httpError(422, 'Nama model tidak valid (tanpa spasi, maks. 100 karakter)');
    const mx = await one('SELECT COALESCE(MAX(sort_order),0) AS n FROM ai_models');
    let n = Number(mx.n); let added = 0;
    for (const m of names) {
      const ex = await one('SELECT id FROM ai_models WHERE provider_id=? AND model=?', [prov.id, m]);
      if (ex) continue;
      await q('INSERT INTO ai_models (id, provider_id, model, label, sort_order) VALUES (?,?,?,?,?)', [uuid(), prov.id, m, names.length === 1 ? (String(req.body.label || '').trim().slice(0, 80) || null) : null, ++n]);
      added++;
    }
    if (!added) throw httpError(409, 'Model tersebut sudah ada di provider ini');
    res.json({ ok: true, added });
  }));
  r.patch('/ajax/ai/models/:id', requireAdmin, ah(async (req, res) => {
    const cur = await one('SELECT * FROM ai_models WHERE id=?', [req.params.id]);
    if (!cur) throw httpError(404, 'Model tidak ditemukan');
    const model = String(req.body.model ?? cur.model).trim();
    if (!model || model.length > 100 || /\s/.test(model)) throw httpError(422, 'Nama model tidak valid (tanpa spasi)');
    const dup = await one('SELECT id FROM ai_models WHERE provider_id=? AND model=? AND id<>?', [cur.provider_id, model, cur.id]);
    if (dup) throw httpError(409, 'Model tersebut sudah ada di provider ini');
    const en = req.body.is_enabled === undefined ? cur.is_enabled : (req.body.is_enabled === true || req.body.is_enabled === 1 || req.body.is_enabled === '1' ? 1 : 0);
    const label = req.body.label === undefined ? cur.label : (String(req.body.label).trim().slice(0, 80) || null);
    await q('UPDATE ai_models SET model=?, label=?, is_enabled=? WHERE id=?', [model, label, en, cur.id]);
    res.json({ ok: true });
  }));
  r.delete('/ajax/ai/models/:id', requireAdmin, ah(async (req, res) => {
    await q('DELETE FROM ai_models WHERE id=?', [req.params.id]);
    res.json({ ok: true });
  }));
  r.get('/ajax/ai/providers/:id/models', requireAdmin, ah(async (req, res) => {
    const p = await one('SELECT * FROM ai_providers WHERE id=?', [req.params.id]);
    if (!p) throw httpError(404, 'AI Provider tidak ditemukan');
    let list;
    try { list = await aiSvc.listModels({ provider: p.kind, key: aiSvc.decryptKey(p.api_key_enc), base: p.base_url }); }
    catch (e) { throw httpError(422, 'Gagal mengambil daftar model: ' + String(e.message || e).slice(0, 160)); }
    const have = (await q('SELECT model FROM ai_models WHERE provider_id=?', [p.id])).map((x) => x.model);
    res.json({ ok: true, models: list, have });
  }));
  r.post('/ajax/ai/models-order', requireAdmin, ah(async (req, res) => {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.map(String).slice(0, 500) : [];
    for (let i = 0; i < ids.length; i++) await q('UPDATE ai_models SET sort_order=? WHERE id=?', [i + 1, ids[i]]);
    res.json({ ok: true });
  }));
  r.post('/ajax/ai/models/:id/test', requireAdmin, ah(async (req, res) => {
    const out = await platformAI.testModel(req.params.id);
    if (!out) throw httpError(404, 'Model tidak ditemukan');
    if (!out.ok) throw httpError(422, 'Tes gagal setelah ' + (out.ms / 1000).toFixed(1) + ' dtk: ' + out.error);
    res.json(out);
  }));
  // ---------- Chat AI pembuat alur ----------
  const assistLimit = rateLimit({ windowMs: 60 * 1000, max: 8, key: (req) => req.user.id });
  // Chat AI berjalan sebagai job di latar belakang: balasan AI bisa >100 dtk (batas Cloudflare = error 524),
  // jadi request langsung dijawab 202 dan browser mengecek hasilnya berkala.
  const assistJobs = new Map();
  setInterval(() => { const old = Date.now() - 20 * 60000; for (const [k, j] of assistJobs) if (j.at < old) assistJobs.delete(k); }, 60000).unref();
  r.post('/ajax/bot/:id/assist', assistLimit, ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    if (!(await platformAI.ready())) throw httpError(503, 'Belum ada model AI aktif. Tambahkan API key di menu AI Provider, lalu modelnya di Konfigurasi AI.');
    for (const j of assistJobs.values()) if (j.userId === req.user.id && j.status === 'running') throw httpError(409, 'Permintaan Chat AI sebelumnya masih diproses. Tunggu sampai selesai.');
    const id = randomToken(12);
    const job = { userId: req.user.id, botId: bot.id, status: 'running', at: Date.now(), out: null, err: null };
    assistJobs.set(id, job);
    botAssist.assist(bot, { message: req.body.message, graph: req.body.graph, history: req.body.history, lang: req.lang })
      .then((out) => { job.out = out; job.status = 'done'; })
      .catch((e) => { job.err = e; job.status = 'error'; })
      .finally(() => { job.at = Date.now(); });
    res.status(202).json({ ok: true, job_id: id });
  }));
  r.get('/ajax/bot/:id/assist/:job', ah(async (req, res) => {
    const job = assistJobs.get(req.params.job);
    if (!job || job.userId !== req.user.id || job.botId !== req.params.id) throw httpError(404, 'Hasil AI tidak ditemukan (server sempat dimulai ulang?). Kirim ulang permintaan.');
    if (job.status === 'running') return res.json({ ok: true, status: 'running', seconds: Math.round((Date.now() - job.at) / 1000) });
    if (job.status === 'error') { assistJobs.delete(req.params.job); return res.json({ ok: true, status: 'error', message: job.err.message || 'Terjadi kesalahan', code: job.err.code || null }); }
    assistJobs.delete(req.params.job);
    res.json({ ok: true, status: 'done', ...job.out });
  }));

  const simLimit = rateLimit({ windowMs: 60 * 1000, max: 40, key: (req) => req.user.id });
  r.post('/ajax/bot/:id/simulate', simLimit, ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    const out = await botSvc.simulate(bot, req.body.graph, req.body.state, req.body.input, req.body.history, req.lang);
    const dv = await one('SELECT min_delay_sec, max_delay_sec FROM devices WHERE id=?', [bot.device_id]);
    const mn = Math.max(1, dv ? dv.min_delay_sec : 3);
    out.pace = { min: mn, max: Math.max(mn, dv ? dv.max_delay_sec : 8), humanize: !!Number(bot.humanize) };
    res.json({ ok: true, ...out });
  }));

  r.delete('/ajax/bot/:id', ah(async (req, res) => {
    const bot = await ownBot(req.user.id, req.params.id);
    await q('DELETE FROM bots WHERE id=?', [bot.id]);
    require('../services/botVersions').removeAll(bot.id);
    botSvc.invalidate(bot.device_id);
    res.json({ ok: true });
  }));

  return r;
};


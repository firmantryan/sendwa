const path = require('path');
const http = require('http');
const express = require('express');
const session = require('express-session');
const MySQLStoreFactory = require('express-mysql-session');
const { Server } = require('socket.io');

const cfg = require('./config');
const { pool, q } = require('./db');
const migrate = require('./migrate');
const rt = require('./realtime');
const { loadBaileys } = require('./wa/baileys');
const { jidToPhone } = require('./utils/helpers');

// Pesan ramah untuk masalah setup database (tanpa membocorkan kredensial)
function dbHint(err) {
  const c = err?.code;
  if (c === 'ER_NO_SUCH_TABLE') return 'Database belum lengkap: tabel belum ada. Mulai ulang aplikasi agar tabel dibuat otomatis.';
  if (c === 'ER_BAD_FIELD_ERROR') return 'Struktur database belum sesuai versi aplikasi. Mulai ulang aplikasi untuk menjalankan migrasi.';
  if (c === 'ER_ACCESS_DENIED_ERROR' || c === 'ER_DBACCESS_DENIED_ERROR') return 'Server tidak bisa masuk ke database: user/password DB di file .env salah.';
  if (c === 'ER_BAD_DB_ERROR') return 'Database yang diatur di file .env tidak ditemukan.';
  if (c === 'ECONNREFUSED' || c === 'ENOTFOUND' || c === 'ETIMEDOUT' || c === 'PROTOCOL_CONNECTION_LOST') return 'Server tidak bisa terhubung ke database. Periksa DB_HOST dan pastikan MySQL berjalan.';
  return null;
}

async function main() {
  await loadBaileys();

  // Siapkan database lebih dulu. MariaDB di Docker bisa baru siap belakangan, jadi dicoba beberapa kali.
  let setupCode = null;
  for (let n = 1; ; n++) {
    try {
      await migrate.run();
      setupCode = await require('./services/setup').announce();
      console.log('[db] OK');
      break;
    } catch (e) {
      const wait = ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', 'PROTOCOL_CONNECTION_LOST'].includes(e.code) && n < 20;
      console.error('[db] ' + (dbHint(e) || e.message) + (wait ? ` Mencoba lagi (${n})...` : ''));
      if (!wait) throw e;
      await new Promise((ok) => setTimeout(ok, 3000));
    }
  }
  const sm = require('./wa/SessionManager');

  const app = express();
  app.set('trust proxy', cfg.TRUST_PROXY);
  const tr = require('./i18n/transform');
  tr.install();
  app.engine('ejs', tr.engine);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.disable('x-powered-by');

  app.use(require('./i18n').middleware);
  const cfgEn = Object.create(cfg); cfgEn.VERSI = cfg.VERSI + '-en';
  // JS dashboard diterjemahkan ke Inggris saat bahasa Inggris dipilih
  app.get(['/assets/js/ui.js', '/assets/js/bot-editor.js', '/assets/js/contact-editor.js'], (req, res, next) => {
    if (req.lang !== 'en') return next();
    res.type('application/javascript').set('Cache-Control', 'public, max-age=604800').send(tr.translateJsFile(path.join(cfg.PUBLIC_DIR, req.path.replace('/assets/', ''))));
  });
  app.use((req, res, next) => {
    res.locals.cfg = req.lang === 'en' ? cfgEn : cfg; // VERSI berbeda agar cache JS/CSS terpisah per bahasa
    res.locals.jidToPhone = jidToPhone;
    next();
  });

  app.use('/assets/uploads', (req, res) => res.status(404).end()); // unggahan hanya lewat /uploads
  app.use('/assets', express.static(path.join(cfg.PUBLIC_DIR), { maxAge: '7d', index: false }));
  app.use('/uploads', express.static(path.join(cfg.PUBLIC_DIR, 'uploads'), {
    maxAge: '30d',
    index: false,
    setHeaders: require('./utils/upload').uploadHeaders,
  }));
  const jsonParser = express.json({ limit: '2mb' });
  // unggah base64 (node n8n) memakai parser besar milik router API, dipasang setelah autentikasi
  app.use((req, res, next) => (req.path === '/api/v1/media/base64' ? next() : jsonParser(req, res, next)));
  app.use(express.urlencoded({ extended: true }));

  const MySQLStore = MySQLStoreFactory(session);
  const store = new MySQLStore({ createDatabaseTable: false, clearExpired: true, checkExpirationInterval: 15 * 60 * 1000 }, pool);
  const sessionMw = session({
    name: 'wg.sid',
    secret: cfg.SESSION_SECRET,
    store,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', secure: cfg.SECURE_COOKIE, maxAge: 30 * 24 * 3600 * 1000 },
  });

  const appRouter = require('./routes/app')(sessionMw);
  app.use(appRouter);

  app.use((req, res) => {
    if (req.path.startsWith('/ajax/') || req.path.startsWith('/api/')) return res.status(404).json({ ok: false, error: 'Tidak ditemukan' });
    res.status(404).render('error', { code: 404, message: 'Halaman tidak ditemukan' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    let status = err.status || err.statusCode || 500;
    let message = err.message || 'Terjadi kesalahan';
    if (err.code === 'LIMIT_FILE_SIZE') { status = 413; message = `Ukuran file maksimal ${cfg.MAX_UPLOAD_MB} MB`; }
    if (status >= 500) {
      console.error(`[error] ${req.method} ${req.originalUrl}`, err);
      message = 'Terjadi kesalahan pada server';
      const hint = dbHint(err);
      if (hint) message = hint;
    }
    if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));
    if (req.path.startsWith('/auth/')) message = require('./i18n').translate(req.lang, message);
    if (req.path.startsWith('/ajax/') || req.path.startsWith('/api/') || req.path.startsWith('/auth/') || req.xhr) {
      return res.status(status).json({ ok: false, error: message, ...(err.retryAfter ? { retry_after: err.retryAfter } : {}) });
    }
    res.status(status).render('error', { code: status, message });
  });

  const server = http.createServer(app);
  const io = new Server(server, { cors: { origin: cfg.APP_URL, credentials: true } });
  io.engine.use(sessionMw);
  io.on('connection', async (socket) => {
    const uid = socket.request.session?.userId;
    if (!uid) return socket.disconnect(true);
    try {
      // anggota tim CS menerima event milik akun pemiliknya
      const u = await require('./db').one('SELECT role, owner_id, status FROM users WHERE id=?', [uid]);
      if (!u || u.status !== 'active') return socket.disconnect(true);
      socket.join('user:' + (u.role === 'cs' && u.owner_id ? u.owner_id : uid));
    } catch { socket.disconnect(true); }
  });
  rt.set(io);

  server.listen(cfg.PORT, async () => {
    console.log(`[${cfg.APP_NAME} v${cfg.VERSI}] berjalan di port ${cfg.PORT}`);
    console.log(`  ${cfg.APP_URL}`);
    if (setupCode) console.log(`\n  Belum ada admin. Buka ${cfg.APP_URL}/setup dan masukkan kode setup / first run, open the URL and enter the setup code:\n\n      ${setupCode}\n`);
    try {
      await q("UPDATE messages SET status='queued' WHERE status='sending'");
      await sm.restoreAll();
      require('./services/scheduler').start();
    } catch (e) {
      console.error('[start] Gagal terhubung ke database:', e.message);
    }
  });

  const shutdown = () => {
    console.log('Mematikan server...');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
main().catch((e) => {
  console.error('Gagal start:', e);
  process.exit(1);
});

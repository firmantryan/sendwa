// Mengelola semua socket WhatsApp pelanggan: start (QR / kode pairing), reconnect,
// stop, logout, dan memulihkan sesi saat server restart.
const pino = require('pino');
const QRCode = require('qrcode');
const cfg = require('../config');
const { q, one } = require('../db');
const rt = require('../realtime');
const { B } = require('./baileys');
const { useMySQLAuthState } = require('./authState');
const { jidToPhone } = require('../utils/helpers');

const logger = pino({ level: cfg.WA_LOG_LEVEL });
let waVersion;

async function getVersion() {
  if (waVersion !== undefined) return waVersion;
  try {
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000));
    waVersion = (await Promise.race([B().fetchLatestBaileysVersion(), timeout])).version || null;
  } catch { waVersion = null; }
  return waVersion;
}

class SessionManager {
  constructor() {
    this.sessions = new Map(); // deviceId -> { sock, userId, open, stopped, auth, ... }
    this.retries = new Map();
  }

  get(deviceId) { return this.sessions.get(deviceId)?.sock || null; }
  isConnected(deviceId) { return this.sessions.get(deviceId)?.open === true; }
  activeCount() { return [...this.sessions.values()].filter((s) => s.open).length; }

  async setStatus(deviceId, status, reason = null, userId = null) {
    await q('UPDATE devices SET status=?, last_disconnect_reason=? WHERE id=?', [status, reason, deviceId]);
    const uid = userId || (await one('SELECT user_id FROM devices WHERE id=?', [deviceId]))?.user_id;
    rt.user(uid, 'device:status', { deviceId, status, reason });
  }

  async start(deviceId, { pairingPhone = null } = {}) {
    const existing = this.sessions.get(deviceId);
    if (existing && !existing.closed) return;

    const dev = await one('SELECT id, user_id FROM devices WHERE id=?', [deviceId]);
    if (!dev) return;
    const { default: makeWASocket, makeCacheableSignalKeyStore, Browsers, DisconnectReason } = B();

    const auth = await useMySQLAuthState(deviceId);
    const linked = !!auth.state.creds.me;
    const version = await getVersion();
    const emit = (event, data) => rt.user(dev.user_id, event, { deviceId, ...data });

    const sock = makeWASocket({
      ...(version ? { version } : {}),
      auth: { creds: auth.state.creds, keys: makeCacheableSignalKeyStore(auth.state.keys, logger) },
      logger,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: true,
      getMessage: async (key) => {
        const m = await one("SELECT body FROM messages WHERE device_id=? AND wa_message_id=? AND direction='out' LIMIT 1", [deviceId, key.id]);
        return m?.body ? { conversation: m.body } : undefined;
      },
    });

    const s = { sock, userId: dev.user_id, open: false, closed: false, stopped: false, qrCount: 0, auth, pairingPhone };
    this.sessions.set(deviceId, s);
    sock.ev.on('creds.update', auth.saveCreds);

    sock.ev.on('connection.update', async (u) => {
      try {
        const { connection, lastDisconnect, qr } = u;

        if (qr && !pairingPhone && !s.stopped) {
          s.qrCount += 1;
          if (s.qrCount > cfg.MAX_QR) {
            await this.stop(deviceId, 'QR kedaluwarsa, silakan coba lagi');
            emit('device:expired', {});
            return;
          }
          const image = await QRCode.toDataURL(qr, { margin: 1, width: 320 });
          await q("UPDATE devices SET status='qr' WHERE id=?", [deviceId]);
          emit('device:qr', { qr: image, count: s.qrCount, max: cfg.MAX_QR });
        }

        if (connection === 'open') {
          s.open = true;
          this.retries.delete(deviceId);
          const phone = jidToPhone(sock.user?.id);
          const waName = sock.user?.name || sock.user?.verifiedName || null;
          await q("UPDATE devices SET status='connected', phone_number=?, wa_name=?, last_connected_at=NOW(), last_disconnect_reason=NULL WHERE id=?",
            [phone, waName, deviceId]);
          emit('device:status', { status: 'connected', phone, waName });
          require('../services/webhook').fire(deviceId, 'connection', { status: 'connected', phone });
          require('./queue').kick(deviceId);
        }

        if (connection === 'close') {
          s.open = false;
          s.closed = true;
          if (this.sessions.get(deviceId) === s) this.sessions.delete(deviceId);
          if (s.stopped) return;

          const code = lastDisconnect?.error?.output?.statusCode;
          const webhook = require('../services/webhook');

          if (code === DisconnectReason.loggedOut) {
            await auth.clear();
            await this.setStatus(deviceId, 'logged_out', 'Perangkat dikeluarkan dari HP', dev.user_id);
            webhook.fire(deviceId, 'connection', { status: 'logged_out' });
            return;
          }
          if (code === DisconnectReason.forbidden) {
            await this.setStatus(deviceId, 'banned', 'Nomor dibatasi oleh WhatsApp (403)', dev.user_id);
            webhook.fire(deviceId, 'connection', { status: 'banned' });
            return;
          }
          // Belum pernah tertaut dan bukan restart setelah scan -> jangan sambung ulang otomatis
          if (!auth.state.creds.me && code !== DisconnectReason.restartRequired) {
            await auth.clear();
            const errMsg = lastDisconnect?.error?.message || '';
            const expired = s.qrCount > 0; // 408 juga dipakai untuk error jaringan, jadi patokannya: QR sudah sempat tampil
            const reason = expired ? 'QR kedaluwarsa, silakan coba lagi' : `Gagal terhubung ke WhatsApp${errMsg ? ': ' + errMsg : ''}`.slice(0, 100);
            await this.setStatus(deviceId, 'disconnected', reason, dev.user_id);
            if (expired) emit('device:expired', {});
            else emit('device:error', { message: reason });
            return;
          }

          const n = (this.retries.get(deviceId) || 0) + 1;
          this.retries.set(deviceId, n);
          if (n > 10) {
            this.retries.delete(deviceId);
            await this.setStatus(deviceId, 'disconnected', 'Gagal tersambung ulang', dev.user_id);
            webhook.fire(deviceId, 'connection', { status: 'disconnected' });
            return;
          }
          const delay = code === DisconnectReason.restartRequired ? 300 : Math.min(60000, 2000 * 2 ** (n - 1));
          await this.setStatus(deviceId, 'connecting', `Menyambung ulang (percobaan ${n})`, dev.user_id);
          setTimeout(() => this.start(deviceId).catch((e) => console.error('[wa] restart', e.message)), delay);
        }
      } catch (e) {
        console.error('[wa] connection.update', e);
      }
    });

    const incoming = require('./incoming');
    sock.ev.on('messages.upsert', (m) => incoming.onUpsert(deviceId, sock, m).catch((e) => console.error('[wa] upsert', e)));
    sock.ev.on('messages.update', (u) => incoming.onUpdate(deviceId, u).catch((e) => console.error('[wa] update', e)));
    sock.ev.on('presence.update', (u) => require('./presence').onUpdate(deviceId, u));
    sock.ev.on('message-receipt.update', (u) => incoming.onReceipt(deviceId, u).catch((e) => console.error('[wa] receipt', e)));

    // Semua listener sudah terpasang; baru sekarang aman melakukan await
    if (!linked) {
      await q('UPDATE devices SET connect_method=? WHERE id=?', [pairingPhone ? 'pairing_code' : 'qr', deviceId]);
      if (!s.closed && !s.open) await q("UPDATE devices SET status='connecting', last_disconnect_reason=NULL WHERE id=? AND status NOT IN ('qr','connected')", [deviceId]);
      if (pairingPhone) {
        setTimeout(async () => {
          if (s.closed || s.stopped) return;
          try {
            const code = await sock.requestPairingCode(pairingPhone);
            emit('device:pairing-code', { code: String(code).match(/.{1,4}/g).join('-') });
          } catch (e) {
            emit('device:error', { message: 'Gagal meminta kode pairing: ' + e.message });
          }
        }, 3000);
      }
    }
  }

  // Putuskan sementara (kredensial tetap, bisa disambung lagi tanpa scan)
  async stop(deviceId, reason = 'Diputus manual') {
    const s = this.sessions.get(deviceId);
    if (s) {
      s.stopped = true;
      this.sessions.delete(deviceId);
      try { s.sock.end(undefined); } catch { /* abaikan */ }
      if (!s.auth.state.creds.me) await s.auth.clear();
    }
    this.retries.delete(deviceId);
    await this.setStatus(deviceId, 'disconnected', reason);
  }

  // Keluar dari WhatsApp (hapus perangkat tertaut) + hapus kredensial
  async logout(deviceId) {
    const s = this.sessions.get(deviceId);
    if (s) {
      s.stopped = true;
      this.sessions.delete(deviceId);
      try { await s.sock.logout(); } catch { /* abaikan */ }
      try { s.sock.end(undefined); } catch { /* abaikan */ }
    }
    await q('DELETE FROM wa_auth_state WHERE device_id=?', [deviceId]);
    this.retries.delete(deviceId);
    await this.setStatus(deviceId, 'logged_out', 'Logout dari dashboard');
  }

  // Dipanggil sekali saat server start
  async restoreAll() {
    await q("UPDATE devices SET status='disconnected' WHERE status IN ('qr')");
    const rows = await q(`SELECT d.id FROM devices d
      WHERE d.status IN ('connected','connecting')
        AND EXISTS (SELECT 1 FROM wa_auth_state a WHERE a.device_id=d.id AND a.category='creds')`);
    await q(`UPDATE devices d SET d.status='disconnected'
      WHERE d.status IN ('connected','connecting')
        AND NOT EXISTS (SELECT 1 FROM wa_auth_state a WHERE a.device_id=d.id AND a.category='creds')`);
    rows.forEach((r, i) => setTimeout(() => this.start(r.id).catch((e) => console.error('[wa] restore', e.message)), i * 1500));
    if (rows.length) console.log(`[wa] Memulihkan ${rows.length} sesi...`);
  }
}

module.exports = new SessionManager();

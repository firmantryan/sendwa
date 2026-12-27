// Antrean kirim per device (tanpa Redis): pesan disimpan di tabel messages
// berstatus 'queued', lalu dikirim satu per satu dengan jeda acak.
const { q, one } = require('../db');
const rt = require('../realtime');
const { sleep, jidToPhone } = require('../utils/helpers');
const { splitBubbles } = require('../utils/bubbles');

const running = new Set();

function kick(deviceId) {
  if (running.has(deviceId)) return;
  running.add(deviceId);
  run(deviceId)
    .catch((e) => console.error('[queue]', e))
    .finally(() => running.delete(deviceId));
}

const wakes = new Map();
function wakeLater(deviceId, ms) {
  clearTimeout(wakes.get(deviceId));
  const t = setTimeout(() => { wakes.delete(deviceId); kick(deviceId); }, Math.min(ms, 900e3));
  if (t.unref) t.unref();
  wakes.set(deviceId, t);
}

const lastSend = new Map(); // deviceId -> waktu (ms) pengiriman terakhir

const rnd = (a, b) => a + Math.random() * (b - a);

// Lama "mengetik" yang terasa wajar: sekitar 0,05 dtk per huruf (kecepatan berubah-ubah), dibatasi 1,5-9 dtk
function typingMs(msg, text) {
  if (msg.message_type === 'text' || msg.message_type === 'buttons' || msg.message_type === 'list') {
    const len = String(text != null ? text : msg.body || '').length;
    return Math.round(Math.min(9000, Math.max(1500, len * rnd(42, 62) + rnd(300, 1200))));
  }
  return Math.round(rnd(1500, 3000));
}

// Tandai pesan masuk dari kontak ini sebagai dibaca (centang biru) sebelum bot "mengetik", seperti orang yang membuka chat dulu
async function readFirst(sock, deviceId, jid) {
  const rows = await q("SELECT wa_message_id, sender_jid FROM messages WHERE device_id=? AND remote_jid=? AND direction='in' AND is_read_by_us=0 AND wa_message_id IS NOT NULL ORDER BY created_at DESC, seq DESC LIMIT 20", [deviceId, jid]);
  if (!rows.length) return false;
  try {
    await sock.readMessages(rows.map((m) => ({ remoteJid: jid, id: m.wa_message_id, participant: m.sender_jid || undefined, fromMe: false })));
    await q("UPDATE messages SET is_read_by_us=1 WHERE device_id=? AND remote_jid=? AND direction='in' AND is_read_by_us=0", [deviceId, jid]);
    return true;
  } catch (_) { return false; }
}

async function run(deviceId) {
  const sm = require('./SessionManager');
  const sender = require('./sender');
  const webhook = require('../services/webhook');

  while (sm.isConnected(deviceId)) {
    const msg = await one(
      "SELECT m.*, TIMESTAMPDIFF(MICROSECOND, m.created_at, NOW(3)) / 1000 AS age_ms FROM messages m WHERE m.device_id=? AND m.direction='out' AND m.status='queued' AND m.created_at <= NOW(3) + INTERVAL 2 SECOND ORDER BY m.priority DESC, m.created_at, m.seq LIMIT 1",
      [deviceId],
    );
    if (!msg) {
      // pesan bot yang ditunda (kotak Jeda): bangunkan antrean lagi saat waktunya
      const nx = await one("SELECT TIMESTAMPDIFF(MICROSECOND, NOW(3), MIN(created_at)) / 1000 AS ms FROM messages WHERE device_id=? AND direction='out' AND status='queued'", [deviceId]);
      if (nx && nx.ms !== null) wakeLater(deviceId, Math.max(500, Number(nx.ms) - 1000));
      return;
    }

    // Jeda perangkat berlaku SEBELUM kirim: antar pesan, dan untuk balasan bot juga sejak pesan pelanggan masuk
    const d = await one('SELECT min_delay_sec, max_delay_sec FROM devices WHERE id=?', [deviceId]);
    const min = Math.max(1, d?.min_delay_sec ?? 3);
    const max = Math.max(min, d?.max_delay_sec ?? 8);
    // pesan prioritas (OTP) memakai jeda pendek tetap 1-2 dtk, bukan jeda device
    const delay = Number(msg.priority) ? (1 + Math.random()) * 1000 : (min + Math.random() * (max - min)) * 1000;
    let wait = lastSend.has(deviceId) ? delay - (Date.now() - lastSend.get(deviceId)) : 0;
    const isBot = msg.source === 'bot';
    if (isBot) wait = Math.max(wait, delay - Number(msg.age_ms || 0));
    wait = Math.max(0, wait);

    let human = false;
    if (isBot) {
      const b = await one('SELECT humanize FROM bots WHERE device_id=?', [deviceId]);
      human = !!(b && Number(b.humanize));
    }
    const sock0 = sm.get(deviceId);
    // balasan bot berupa teks panjang dipecah jadi beberapa gelembung
    const parts = human && msg.message_type === 'text' ? splitBubbles(msg.body) : null;
    const bubbles = parts && parts.length ? parts : [null];
    const typings = bubbles.map((t) => (human ? typingMs(msg, t) : 0));
    if (human && sock0) {
      const pres = require('./presence');
      pres.cancelOffline(deviceId);
      const readPause = rnd(600, 1800);
      await sleep(Math.max(0, wait - typings[0] - readPause));
      if (!sm.isConnected(deviceId)) return;
      try { await sock0.sendPresenceUpdate('available'); } catch (_) { /* abaikan */ }
      await readFirst(sock0, deviceId, msg.remote_jid);
      await sleep(readPause);
      try { await sock0.presenceSubscribe(msg.remote_jid); } catch (_) { /* abaikan */ }
      // pelanggan masih mengetik -> tunggu dulu (maks. 20 dtk) supaya balasan tidak menyela
      await pres.holdWhileTyping(deviceId, msg.remote_jid, 20000, sleep);
      if (!sm.isConnected(deviceId)) return;
      try { await sock0.sendPresenceUpdate('composing', msg.remote_jid); } catch (_) { /* abaikan */ }
      await sleep(typings[0]);
      try { await sock0.sendPresenceUpdate('paused', msg.remote_jid); } catch (_) { /* abaikan */ }
    } else {
      await sleep(wait);
    }
    if (!sm.isConnected(deviceId)) return;

    const lock = await q("UPDATE messages SET status='sending' WHERE id=? AND status='queued'", [msg.id]);
    if (!lock.affectedRows) continue;

    const startedAt = Date.now();
    try {
      const result = await sender.send(sm.get(deviceId), bubbles[0] == null ? msg : { ...msg, body: bubbles[0] });
      // gelembung berikutnya: jeda sebentar, mengetik, kirim
      for (let i = 1; i < bubbles.length && sm.isConnected(deviceId); i++) {
        const sk = sm.get(deviceId);
        try {
          await sleep(rnd(700, 1800));
          if (require('./presence').ownerSince(deviceId, msg.remote_jid, startedAt)) break; // pemilik sudah membalas dari HP
          try { await sk.sendPresenceUpdate('composing', msg.remote_jid); } catch (_) { /* abaikan */ }
          await sleep(typings[i]);
          try { await sk.sendPresenceUpdate('paused', msg.remote_jid); } catch (_) { /* abaikan */ }
          await sender.send(sk, { ...msg, body: bubbles[i], wa_message_id: undefined });
        } catch (e) { console.warn('[queue] gelembung lanjutan gagal:', e.message); break; }
      }
      await q("UPDATE messages SET status=IF(status='sending','sent',status), sent_at=NOW(), used_fallback=? WHERE id=?",
        [result.fallback ? 1 : 0, msg.id]);
      await q('INSERT INTO daily_usage (device_id, usage_date, messages_sent) VALUES (?, CURDATE(), 1) ON DUPLICATE KEY UPDATE messages_sent=messages_sent+1', [deviceId]);
      rt.user(msg.user_id, 'message:status', { id: msg.id, status: 'sent', fallback: !!result.fallback });
      webhook.fire(deviceId, 'message.status', {
        message_id: msg.id, wa_message_id: msg.wa_message_id, to: msg.remote_phone || jidToPhone(msg.remote_jid), status: 'sent',
      });
    } catch (e) {
      const err = String(e?.message || e).slice(0, 255);
      await q("UPDATE messages SET status='failed', error_message=? WHERE id=?", [err, msg.id]);
      rt.user(msg.user_id, 'message:status', { id: msg.id, status: 'failed', error: err });
      webhook.fire(deviceId, 'message.status', {
        message_id: msg.id, wa_message_id: msg.wa_message_id, to: msg.remote_phone || jidToPhone(msg.remote_jid), status: 'failed', error: err,
      });
    }
    lastSend.set(deviceId, Date.now());
    if (human) require('./presence').scheduleOffline(deviceId, () => sm.get(deviceId));
  }
}

module.exports = { kick };

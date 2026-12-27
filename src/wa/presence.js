// Status "sedang mengetik" dari lawan bicara + presence online/offline akun kita selama balasan bot.
const lastTyping = new Map(); // `${deviceId}|${jid}` -> waktu (ms) terakhir terlihat mengetik/merekam
const offlineTimers = new Map(); // deviceId -> timer
const TTL = 15000;

function onUpdate(deviceId, { id, presences }) {
  const now = Date.now();
  for (const [jid, p] of Object.entries(presences || {})) {
    const typing = p && (p.lastKnownPresence === 'composing' || p.lastKnownPresence === 'recording');
    for (const k of new Set([id, jid])) {
      if (!k) continue;
      if (typing) lastTyping.set(`${deviceId}|${k}`, now);
      else lastTyping.delete(`${deviceId}|${k}`);
    }
  }
}

function isTyping(deviceId, jid) {
  const t = lastTyping.get(`${deviceId}|${jid}`);
  if (!t) return false;
  if (Date.now() - t > TTL) { lastTyping.delete(`${deviceId}|${jid}`); return false; }
  return true;
}

// Pemilik membalas dari HP: catat waktunya agar gelembung bot yang tersisa tidak dikirim
const ownerAt = new Map();
function markOwner(deviceId, jid) { ownerAt.set(`${deviceId}|${jid}`, Date.now()); }
function ownerSince(deviceId, jid, since) { return (ownerAt.get(`${deviceId}|${jid}`) || 0) >= since; }

// Tahan balasan selama pelanggan masih mengetik (maksimal maxMs); true bila sempat menunggu
async function holdWhileTyping(deviceId, jid, maxMs, sleep) {
  const until = Date.now() + maxMs;
  let waited = false;
  while (isTyping(deviceId, jid) && Date.now() < until) { waited = true; await sleep(1000); }
  return waited;
}

// Setelah selesai membalas, akun terlihat offline lagi beberapa saat kemudian (20-90 dtk)
function scheduleOffline(deviceId, sockOf) {
  cancelOffline(deviceId);
  const ms = 20000 + Math.random() * 70000;
  const t = setTimeout(async () => {
    offlineTimers.delete(deviceId);
    try { const s = sockOf(); if (s) await s.sendPresenceUpdate('unavailable'); } catch (_) { /* abaikan */ }
  }, ms);
  t.unref();
  offlineTimers.set(deviceId, t);
}
function cancelOffline(deviceId) {
  const t = offlineTimers.get(deviceId);
  if (t) { clearTimeout(t); offlineTimers.delete(deviceId); }
}

module.exports = { markOwner, ownerSince, onUpdate, isTyping, holdWhileTyping, scheduleOffline, cancelOffline };

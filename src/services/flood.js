// Anti-flood: membatasi kecepatan kirim ke satu tujuan dan per device, supaya nomor tidak terlihat seperti mesin.
// Berlaku untuk pesan dari API dan dashboard. Pesan bot, auto-balas, broadcast (punya jeda sendiri) dan pesan prioritas (OTP) dilewati.
const { q, one } = require('../db');
const { httpError } = require('../utils/helpers');

const APPLIES = new Set(['api', 'dashboard']);

function fmtWait(sec) {
  if (sec < 90) return Math.max(1, Math.round(sec)) + ' detik';
  if (sec < 5400) return Math.round(sec / 60) + ' menit';
  return Math.round(sec / 3600) + ' jam';
}

// Hitung pesan keluar (selain gagal & bot) dalam jendela waktu; kembalikan jumlah dan detik sampai yang tertua keluar dari jendela
async function windowStat(device, jid, seconds) {
  const where = "device_id=? AND direction='out' AND status<>'failed' AND source IN ('api','dashboard') AND created_at > DATE_SUB(NOW(), INTERVAL ? SECOND)" + (jid ? ' AND remote_jid=?' : '');
  const args = jid ? [device.id, seconds, jid] : [device.id, seconds];
  const r = await one(`SELECT COUNT(*) AS n, TIMESTAMPDIFF(SECOND, NOW(), DATE_ADD(MIN(created_at), INTERVAL ? SECOND)) AS free_in FROM messages WHERE ${where}`, [seconds, ...args]);
  return { n: Number(r.n || 0), freeIn: Math.max(1, Number(r.free_in || 1)) };
}

/**
 * Lempar error 429 bila kirim ke `jid` melewati batas device. 0 = batas dimatikan.
 * Dashboard (diketik manusia) mendapat batas 2x lipat.
 */
async function check(device, jid, opt = {}) {
  if (opt.priority || !APPLIES.has(opt.source || 'api')) return;
  const mult = opt.source === 'dashboard' ? 2 : 1;
  const rules = [
    { limit: Number(device.flood_chat_10min) * mult, sec: 600, chat: true, label: 'dalam 10 menit' },
    { limit: Number(device.flood_chat_hour) * mult, sec: 3600, chat: true, label: 'dalam 1 jam' },
    { limit: Number(device.flood_device_hour) * mult, sec: 3600, chat: false, label: 'dalam 1 jam (seluruh device)' },
  ];
  for (const r of rules) {
    if (!(r.limit > 0)) continue;
    const st = await windowStat(device, r.chat ? jid : null, r.sec);
    if (st.n >= r.limit) {
      const err = httpError(429, r.chat
        ? `Terlalu banyak pesan ke nomor ini (${st.n} pesan ${r.label}, batas ${r.limit}). Gabungkan isi pesan menjadi satu, atau coba lagi dalam ${fmtWait(st.freeIn)}. Pesan tidak dikirim.`
        : `Batas kirim device tercapai (${st.n} pesan ${r.label}, batas ${r.limit}). Coba lagi dalam ${fmtWait(st.freeIn)}. Pesan tidak dikirim.`);
      err.retryAfter = st.freeIn;
      throw err;
    }
  }
}

module.exports = { check, fmtWait };

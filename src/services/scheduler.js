// Tugas berkala: jalankan broadcast terjadwal, tandai broadcast selesai,
// bersihkan log webhook lama.
const { q } = require('../db');
const broadcast = require('./broadcast');

async function tick() {
  const due = await q("SELECT id FROM broadcasts WHERE status='scheduled' AND scheduled_at <= NOW()");
  for (const b of due) await broadcast.start(b.id);
  await require('./bot').runTimeouts().catch((e) => console.error('[scheduler:tindak lanjut]', e.message));

  await q(`UPDATE broadcasts b SET b.status='done'
    WHERE b.status='running' AND NOT EXISTS (
      SELECT 1 FROM broadcast_recipients r LEFT JOIN messages m ON m.id = r.message_id
      WHERE r.broadcast_id = b.id AND (r.status='pending' OR m.status IN ('queued','sending')))`);
}

async function daily() {
  await q('DELETE FROM webhook_logs WHERE created_at < NOW() - INTERVAL 14 DAY');
  await q('DELETE FROM activity_logs WHERE created_at < NOW() - INTERVAL 90 DAY');
  await q('DELETE FROM bot_node_stats WHERE stat_date < CURDATE() - INTERVAL 180 DAY');
}

function start() {
  const safe = (fn, label) => () => fn().catch((e) => console.error(`[scheduler:${label}]`, e.message));
  setInterval(safe(tick, 'tick'), 30 * 1000);
  setInterval(safe(daily, 'daily'), 24 * 3600 * 1000);
  safe(tick, 'tick')();
  safe(daily, 'daily')();
}

module.exports = { start };

// Riwayat versi alur: setiap Simpan menyimpan salinan alur sebelumnya sebagai berkas JSON (format ekspor) di data/bot-versions/<bot>/
const fs = require('fs');
const path = require('path');
const cfg = require('../config');
const { httpError } = require('../utils/helpers');

const KEEP = 20;
const ID = /^\d{13}$/;
const dir = (botId) => { if (!/^[0-9a-f-]{36}$/i.test(botId)) throw httpError(404, 'Versi tidak ditemukan'); return path.join(cfg.DATA_DIR, 'bot-versions', botId); };
const files = (botId) => { try { return fs.readdirSync(dir(botId)).filter((f) => f.endsWith('.json') && ID.test(f.slice(0, -5))).sort().reverse(); } catch (_) { return []; } };

function add(botId, flow) {
  const body = JSON.stringify(flow);
  const all = files(botId);
  if (all[0] && fs.readFileSync(path.join(dir(botId), all[0]), 'utf8') === body) return;
  fs.mkdirSync(dir(botId), { recursive: true });
  fs.writeFileSync(path.join(dir(botId), Date.now() + '.json'), body);
  files(botId).slice(KEEP).forEach((f) => fs.unlinkSync(path.join(dir(botId), f)));
}
const read = (botId, id) => {
  if (!ID.test(id)) throw httpError(404, 'Versi tidak ditemukan');
  try { return JSON.parse(fs.readFileSync(path.join(dir(botId), id + '.json'), 'utf8')); } catch (_) { throw httpError(404, 'Versi tidak ditemukan'); }
};
const list = (botId) => files(botId).map((f) => { const id = f.slice(0, -5); let n = 0; let e = 0; try { const j = read(botId, id); n = j.nodes.length; e = j.edges.length; } catch (_) { /* berkas rusak */ } return { id, at: Number(id), nodes: n, edges: e }; });
const removeAll = (botId) => fs.rmSync(dir(botId), { recursive: true, force: true });
module.exports = { add, read, list, removeAll, KEEP };

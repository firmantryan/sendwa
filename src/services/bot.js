// Bot alur: penyimpanan graf (node + aturan), eksekusi pesan masuk, ambil alih CS, dan simulator.
const { q, one, pool } = require('../db');
const rt = require('../realtime');
const { uuid, httpError, isSafeWebhookUrl, isSafeMediaUrl } = require('../utils/helpers');
const cfgApp = require('../config');
const engine = require('./botEngine');
const ai = require('./ai');

const F = require('./botFields');
const contacts = require('./contacts');
const { NODE_TYPES, MSG_TYPES, MEDIA_TYPES, MATCH_TYPES, EXTRA, EXTRA_COLS } = F;
const COND_FIELDS = ['pesan', 'nama', 'nomor', 'tipe', 'jam', 'hari'];
const COND_OPS = ['equals', 'not_equals', 'contains', 'not_contains', 'starts_with', 'ends_with', 'regex', 'empty', 'not_empty', 'between', 'not_between', 'gt', 'lt'];
const MAX_IF_CONDS = 5;
const MAX_SWITCH_CASES = 30;
// field kondisi: bawaan, 'label', atau 'var:<nama data pelanggan>'
const condField = (f) => (COND_FIELDS.includes(f) || f === 'label' || (/^var:/.test(String(f)) && F.varName(String(f).slice(4)) === String(f).slice(4)) ? String(f) : 'pesan');
const MAX_TIMEOUTS = 3; // tindak lanjut berturut-turut tanpa balasan pelanggan
const MAX_NODES = 200;
const MAX_EDGES = 600;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cut = (v, n) => (v == null ? '' : String(v)).slice(0, n);
const num = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const slug = (s) => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);

// ---------- cache konfigurasi per device ----------
const cache = new Map();
const invalidate = (deviceId) => { if (deviceId) cache.delete(deviceId); else cache.clear(); };

function buildCfg(bot, nodes, edges, aiReady = false) {
  const nmap = new Map();
  for (const n of nodes) nmap.set(n.id, { ...n, options: [...(n.options || [])].sort((a, b) => a.sort_order - b.sort_order), conds: [...(n.conds || [])].sort((a, b) => a.sort_order - b.sort_order) });
  const emap = new Map();
  for (const e of edges) {
    if (!nmap.has(e.from_node_id) || !nmap.has(e.to_node_id)) continue;
    if (!emap.has(e.from_node_id)) emap.set(e.from_node_id, []);
    emap.get(e.from_node_id).push(e);
  }
  for (const l of emap.values()) l.sort((a, b) => a.sort_order - b.sort_order);
  const all = [...nmap.values()];
  const globals = all.filter((n) => n.node_type === 'global').sort((a, b) => (a.pos_y - b.pos_y) || (a.pos_x - b.pos_x));
  return {
    bot, nodes: nmap, edges: emap, globals, aiReady,
    start: all.find((n) => n.node_type === 'start') || null,
    fallbackAi: all.find((n) => n.node_type === 'ai' && n.is_fallback) || null,
  };
}

async function loadCfg(bot) {
  const nodes = await q('SELECT * FROM bot_nodes WHERE bot_id=? ORDER BY created_at, id', [bot.id]);
  const ids = nodes.map((n) => n.id);
  const opts = ids.length ? await q('SELECT * FROM bot_node_options WHERE node_id IN (?) ORDER BY sort_order', [ids]) : [];
  const edges = await q('SELECT * FROM bot_edges WHERE bot_id=? ORDER BY sort_order', [bot.id]);
  const by = {};
  for (const o of opts) (by[o.node_id] = by[o.node_id] || []).push(o);
  const cds = ids.length ? await q('SELECT * FROM bot_node_conditions WHERE node_id IN (?) ORDER BY sort_order', [ids]) : [];
  const cby = {};
  for (const c of cds) (cby[c.node_id] = cby[c.node_id] || []).push(c);
  const hrs = ids.length ? await q('SELECT node_id, day_of_week, open_time, close_time FROM bot_node_hours WHERE node_id IN (?)', [ids]) : [];
  const hol = ids.length ? await q('SELECT node_id, holiday_date FROM bot_node_holidays WHERE node_id IN (?)', [ids]) : [];
  nodes.forEach((n) => {
    n.options = by[n.id] || []; n.conds = cby[n.id] || [];
    n.hours = F.cleanHours(hrs.filter((h) => h.node_id === n.id).map((h) => ({ day: h.day_of_week, open: h.open_time, close: h.close_time })));
    n.holidays = F.cleanHolidays(hol.filter((h) => h.node_id === n.id).map((h) => h.holiday_date));
  });
  const cfg = buildCfg(bot, nodes, edges, ai.hasUsable(await ai.modelsFor(bot.id)));
  if (bot.test_mode) cfg.testNumbers = new Set((await q('SELECT phone FROM bot_test_numbers WHERE bot_id=?', [bot.id])).map((r) => r.phone));
  return cfg;
}

async function cfgForDevice(deviceId) {
  const hit = cache.get(deviceId);
  if (hit && Date.now() - hit.t < 5000) return hit.cfg;
  const bot = await one('SELECT * FROM bots WHERE device_id=?', [deviceId]);
  const cfg = bot ? await loadCfg(bot) : null;
  cache.set(deviceId, { t: Date.now(), cfg });
  return cfg;
}

// ---------- validasi & normalisasi graf dari editor ----------
function normalizeGraph(raw) {
  const g = raw && typeof raw === 'object' ? raw : {};
  const rn = Array.isArray(g.nodes) ? g.nodes : [];
  const re = Array.isArray(g.edges) ? g.edges : [];
  if (rn.length > MAX_NODES) throw httpError(422, `Maksimal ${MAX_NODES} node`);
  if (re.length > MAX_EDGES) throw httpError(422, `Maksimal ${MAX_EDGES} garis aturan`);
  const seen = new Set();
  const usedCond = new Set();
  const nodes = [];
  for (const n of rn) {
    const id = String(n?.id || '');
    if (!UUID_RE.test(id) || seen.has(id)) throw httpError(422, 'ID node tidak valid, muat ulang halaman lalu coba lagi');
    seen.add(id);
    const type = NODE_TYPES.includes(n.type) ? n.type : null;
    if (!type) throw httpError(422, 'Tipe node tidak dikenal');
    const msgType = MSG_TYPES.includes(n.msg_type) ? n.msg_type : 'text';
    const node = {
      id, node_type: type, name: cut(n.name, 80).trim(), pos_x: num(n.x, -100000, 100000, 0), pos_y: num(n.y, -100000, 100000, 0),
      msg_type: type === 'message' ? msgType : 'text', conds: [],
      cond_join: n.cond_join === 'or' ? 'or' : 'and', switch_field: condField(n.switch_field),
      body: cut(n.body, 4000), footer: cut(n.footer, 60), media_url: isSafeMediaUrl(cut(n.media_url, 500), [cfgApp.APP_URL]) ? cut(n.media_url, 500) : '',
      list_button_text: cut(n.list_button_text, 20), webhook_url: cut(n.webhook_url, 500), options: [],
      ai_instructions: type === 'ai' ? cut(n.ai_instructions, 4000).trim() : '', ai_knowledge: type === 'ai' ? cut(n.ai_knowledge, 30000).trim() : '',
      ai_history: type === 'ai' ? num(n.ai_history, 2, 20, 8) : 8, ai_source_id: type === 'ai' && UUID_RE.test(String(n.ai_source_id || '')) ? String(n.ai_source_id) : null,
      hours: type === 'hours' ? F.cleanHours(n.hours) : [], holidays: type === 'hours' ? F.cleanHolidays(n.holidays) : [],
      is_fallback: type === 'ai' && (n.is_fallback === true || n.is_fallback === 1) && !nodes.some((x) => x.is_fallback) ? 1 : 0,
    };
    for (const k of EXTRA_COLS) node[k] = EXTRA[k].on.includes(type) ? EXTRA[k].clean(n[k]) : EXTRA[k].def;
    if (type === 'message' && (msgType === 'buttons' || msgType === 'list')) {
      const max = msgType === 'buttons' ? 3 : 10;
      const lim = msgType === 'buttons' ? 20 : 24;
      const used = new Set();
      for (const o of (Array.isArray(n.options) ? n.options : []).slice(0, max)) {
        const label = cut(o.label, lim).trim();
        if (!label) continue;
        let value = cut(o.value, 100).trim() || slug(label) || 'opsi';
        let k = 2; const base = value;
        while (used.has(value)) value = `${base}_${k++}`.slice(0, 100);
        used.add(value);
        node.options.push({ kind: msgType === 'buttons' ? 'button' : 'row', sort_order: node.options.length, label, value, description: cut(o.description, 72) || null });
      }
    }
    if (type === 'if' || type === 'switch' || type === 'random') {
      const max = type === 'if' ? MAX_IF_CONDS : type === 'random' ? 5 : MAX_SWITCH_CASES;
      for (const c of (Array.isArray(n.conds) ? n.conds : []).slice(0, max)) {
        const cid = UUID_RE.test(String(c?.id || '')) && !usedCond.has(String(c.id)) ? String(c.id) : uuid();
        usedCond.add(cid);
        if (c && c.id && cid !== String(c.id)) (node.condMap = node.condMap || {})[String(c.id)] = cid;
        node.conds.push({
          id: cid, sort_order: node.conds.length,
          field: type === 'if' ? condField(c?.field) : node.switch_field,
          operator: COND_OPS.includes(c?.operator) ? c.operator : 'equals',
          value: type === 'random' ? String(num(c?.value, 0, 100, 50)) : cut(c?.value, 255), label: type !== 'if' ? cut(c?.label, 60).trim() : '',
        });
      }
    }
    nodes.push(node);
  }
  if (nodes.filter((n) => n.node_type === 'start').length > 1) throw httpError(422, 'Hanya boleh ada satu node Mulai');
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edges = [];
  const order = new Map();
  for (const e of re) {
    const from = byId.get(String(e?.from)); const to = byId.get(String(e?.to));
    if (!from || !to) continue; // garis yatim dibuang
    if (F.noOut(from) || F.noIn(to)) continue;
    let mt = MATCH_TYPES.includes(e.match_type) ? e.match_type : 'any';
    let mv = cut(e.match_value, 500);
    const named = ['yes', 'no', 'case', 'else', 'ok', 'fail', 'next', 'timeout'].includes(mt);
    const taken = () => edges.some((x) => x.from_node_id === from.id && x.match_type === mt && x.match_value === mv);
    if (from.node_type === 'switch' || from.node_type === 'random') {
      if (mt === 'case') {
        mv = (from.condMap && from.condMap[mv]) || mv;
        if (!from.conds.some((c) => c.id === mv)) continue;
      } else if (mt === 'else' && from.node_type === 'switch') mv = '';
      else continue;
      if (taken()) continue; // satu tujuan per jalur
    } else if (F.isBranch(from) || mt === 'timeout') {
      if (!F.branchKeys(from).includes(mt)) continue;
      mv = '';
      if (taken()) continue;
    } else if (from.node_type === 'message' && mt === 'next') {
      mv = ''; if (taken()) continue;
    } else if (['delay', 'set', 'label', 'save', 'webhook', 'start'].includes(from.node_type)) {
      mt = 'any'; mv = ''; if (taken()) continue;
    } else if (named) { mt = 'any'; mv = ''; }
    const o = order.get(from.id) || 0; order.set(from.id, o + 1);
    edges.push({ id: UUID_RE.test(String(e.id || '')) ? e.id : uuid(), from_node_id: from.id, to_node_id: to.id, match_type: mt, match_value: mv, sort_order: o });
  }
  nodes.forEach((n) => { delete n.condMap; });
  return { nodes, edges };
}

// Temuan pemeriksaan alur: level 'error' menghalangi pengaktifan bot
function analyze(cfg) {
  const issues = [];
  const add = (level, node_id, text) => issues.push({ level, node_id, text });
  const nodes = [...cfg.nodes.values()];
  const bot = cfg.bot;
  const aiReady = !!cfg.aiReady;
  if (bot.test_mode) add('warn', null, 'Mode tes aktif: bot hanya membalas nomor yang didaftarkan di Pengaturan. Matikan mode tes agar semua pelanggan dibalas.');
  if (!cfg.start) add('error', null, 'Node Mulai tidak ada');
  else if (!(cfg.edges.get(cfg.start.id) || []).length) add('error', cfg.start.id, 'Node Mulai belum tersambung ke pesan pertama');

  const seen = new Set();
  const stack = [cfg.start, cfg.fallbackAi, ...cfg.globals].filter(Boolean).map((n) => n.id);
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of cfg.edges.get(id) || []) stack.push(e.to_node_id);
  }
  const label = (n) => n.name || { start: 'Mulai', message: 'Pesan', ai: 'AI', handoff: 'Hubungi CS', webhook: 'Webhook', global: 'Kata kunci global', if: 'IF', switch: 'Switch', ask: 'Tanya', hours: 'Jam operasional', delay: 'Jeda', set: 'Atur data', label: 'Label', random: 'Acak', save: 'Simpan data', lookup: 'Cek tiket', end: 'Selesai', note: 'Catatan' }[n.node_type];
  for (const n of nodes) {
    const edges = cfg.edges.get(n.id) || [];
    if (n.node_type === 'note') continue;
    if (n.node_type !== 'start' && n.node_type !== 'global' && !seen.has(n.id)) add('warn', n.id, `"${label(n)}" tidak terhubung dari Mulai / kata kunci global, tidak akan pernah dijalankan`);
    if (n.node_type === 'message') {
      if (MEDIA_TYPES.includes(n.msg_type)) { if (!n.media_url) add('error', n.id, `"${label(n)}": berkas belum diunggah`); }
      else if (!String(n.body || '').trim()) add('error', n.id, `"${label(n)}": isi pesan masih kosong`);
      if ((n.msg_type === 'buttons' || n.msg_type === 'list') && !n.options.length) add('error', n.id, `"${label(n)}": belum ada ${n.msg_type === 'buttons' ? 'tombol' : 'baris list'}`);
      if (edges.some((e) => e.match_type === 'next') && edges.length > 1) add('warn', n.id, `"${label(n)}": aturan "langsung lanjut" membuat aturan lain di kotak ini tidak terpakai`);
      const hasAny = edges.some((e) => e.match_type === 'any' || e.match_type === 'next');
      if (!hasAny) for (const o of n.options) if (!edges.some((e) => e.match_type === 'option' && e.match_value === o.value)) add('warn', n.id, `"${label(n)}": pilihan "${o.label}" belum punya tujuan`);
    }
    if (n.node_type === 'ai' && !aiReady) add('error', n.id, `"${label(n)}": belum ada model AI aktif (tab Model AI)`);
    if (n.node_type === 'webhook' && !(n.webhook_url && isSafeWebhookUrl(n.webhook_url))) add('error', n.id, `"${label(n)}": URL webhook kosong atau tidak valid`);
    if (n.node_type === 'global' && !edges.length) add('warn', n.id, `"${label(n)}": belum punya aturan`);
    const missing = (key, nm) => { if (!edges.some((e) => e.match_type === key)) add('warn', n.id, `"${label(n)}": jalur "${nm}" belum tersambung`); };
    if (n.node_type === 'ask') {
      if (!String(n.body || '').trim()) add('error', n.id, `"${label(n)}": pertanyaan masih kosong`);
      if (!n.var_name) add('error', n.id, `"${label(n)}": nama data untuk menyimpan jawaban belum diisi`);
      missing('ok', 'Terjawab');
    }
    if (Number(n.timeout_minutes) > 0) missing('timeout', 'Tidak dibalas');
    if (n.node_type === 'hours') {
      if (!(n.hours || []).length) add('error', n.id, `"${label(n)}": jam buka belum diisi`);
      missing('yes', 'Buka'); missing('no', 'Tutup');
    }
    if (n.node_type === 'lookup') { missing('yes', 'Ditemukan'); missing('no', 'Tidak ditemukan'); }
    if (n.node_type === 'set' && !n.var_name) add('error', n.id, `"${label(n)}": nama data belum diisi`);
    if (n.node_type === 'label' && !n.label_name) add('error', n.id, `"${label(n)}": nama label belum diisi`);
    if (n.node_type === 'save' && !n.form_name) add('error', n.id, `"${label(n)}": nama form belum diisi`);
    if (['delay', 'set', 'label', 'save'].includes(n.node_type) && !edges.length) add('warn', n.id, `"${label(n)}": belum tersambung ke kotak berikutnya`);
    if (n.node_type === 'random') {
      if (n.conds.length < 2) add('error', n.id, `"${label(n)}": minimal 2 jalur`);
      if (n.conds.length && !n.conds.some((c) => Number(c.value) > 0)) add('error', n.id, `"${label(n)}": semua bobot jalur 0`);
      n.conds.forEach((c, i) => { if (!edges.some((e) => e.match_type === 'case' && e.match_value === c.id)) add('warn', n.id, `"${label(n)}": jalur "${c.label || i + 1}" belum punya tujuan`); });
    }
    if (n.node_type === 'if') {
      if (!n.conds.length) add('error', n.id, `"${label(n)}": belum ada kondisi`);
      for (const c of n.conds) { const m = engine.condIssue(c.field, c); if (m) add('error', n.id, `"${label(n)}": kondisi "${c.field}" ${m}`); }
      if (!edges.some((e) => e.match_type === 'yes')) add('warn', n.id, `"${label(n)}": jalur "Ya" belum tersambung`);
      if (!edges.some((e) => e.match_type === 'no')) add('warn', n.id, `"${label(n)}": jalur "Tidak" belum tersambung`);
    }
    if (n.node_type === 'switch') {
      if (!n.conds.length) add('error', n.id, `"${label(n)}": belum ada kasus`);
      for (const c of n.conds) {
        const m = engine.condIssue(n.switch_field, c);
        const nm = c.label || c.value || '?';
        if (m) add('error', n.id, `"${label(n)}": kasus "${nm}" ${m}`);
        else if (!edges.some((e) => e.match_type === 'case' && e.match_value === c.id)) add('warn', n.id, `"${label(n)}": kasus "${nm}" belum punya tujuan`);
      }
      if (!edges.some((e) => e.match_type === 'else')) add('warn', n.id, `"${label(n)}": jalur "Lainnya" belum tersambung, pesan yang tidak cocok kasus mana pun memakai penanganan "tidak ada aturan yang cocok"`);
    }
    for (const e of edges) {
      if (F.isBranch(n) || e.match_type === 'timeout' || e.match_type === 'next') continue;
      const to = cfg.nodes.get(e.to_node_id);
      const where = `${label(n)} → ${to ? label(to) : '?'}`;
      if (n.node_type === 'global' && (e.match_type === 'any' || e.match_type === 'option')) add('error', n.id, `${where}: kata kunci global tidak boleh bersyarat "selalu"/"pilihan"`);
      if (['equals', 'contains', 'starts_with', 'regex'].includes(e.match_type) && !String(e.match_value || '').trim()) add('error', n.id, `${where}: kata yang dicocokkan masih kosong`);
      if (e.match_type === 'regex' && e.match_value && !engine.safeRegex(e.match_value)) add('error', n.id, `${where}: pola regex tidak valid atau terlalu berat`);
      if (e.match_type === 'option' && !n.options.some((o) => o.value === e.match_value)) add('error', n.id, `${where}: tombol/pilihan yang dituju sudah tidak ada`);
    }
  }
  if (bot.fallback_mode === 'ai' && !cfg.fallbackAi) add('warn', null, 'Pengaturan "jika tidak cocok → AI" dipilih tetapi belum ada kotak AI yang ditandai sebagai penjawab cadangan. Buka kotak AI lalu centang pilihan itu.');
  else if (bot.fallback_mode === 'ai' && !aiReady) add('warn', null, 'Pengaturan "jika tidak cocok → AI" dipilih tetapi belum ada model AI aktif. Bot akan memakai "ulangi menu".');
  return issues;
}

// Pemeriksaan alur dari graf editor (belum tentu tersimpan)
async function checkGraph(bot, graph) {
  const { nodes, edges } = normalizeGraph(graph);
  return analyze(buildCfg(bot, nodes, edges, ai.hasUsable(await ai.modelsFor(bot.id))));
}

// ---------- simpan graf ----------
const COLS = ['node_type', 'name', 'pos_x', 'pos_y', 'msg_type', 'body', 'footer', 'media_url', 'list_button_text', 'webhook_url', 'ai_instructions', 'ai_knowledge', 'ai_history', 'ai_source_id', 'is_fallback', 'cond_join', 'switch_field', ...EXTRA_COLS];
async function saveGraph(bot, raw) {
  const { nodes, edges } = normalizeGraph(raw);
  if (!nodes.some((n) => n.node_type === 'start')) throw httpError(422, 'Alur harus punya kotak Mulai. Muat ulang halaman lalu coba lagi.');
  const srcIds = [...new Set(nodes.map((n) => n.ai_source_id).filter(Boolean))];
  if (srcIds.length) {
    const okSrc = new Set((await q('SELECT id FROM data_sources WHERE user_id=? AND id IN (?)', [bot.user_id, srcIds])).map((r) => r.id));
    nodes.forEach((n) => { if (n.ai_source_id && !okSrc.has(n.ai_source_id)) n.ai_source_id = null; });
  }
  try { // salinan alur lama untuk Riwayat versi; kegagalan di sini tidak boleh menghalangi simpan
    const old = await graphOf(bot);
    if (old.nodes.length) require('./botVersions').add(bot.id, require('./botPortable').toPortable(old, bot.name).flow);
  } catch (e) { console.warn('[bot] riwayat versi:', e.message); }
  const conn = await pool.getConnection();
  const idMap = {};
  try {
    await conn.beginTransaction();
    const [exist] = await conn.query('SELECT id FROM bot_nodes WHERE bot_id=?', [bot.id]);
    const mine = new Set(exist.map((r) => r.id));
    // id yang sudah dipakai bot lain -> beri id baru
    const clash = nodes.map((n) => n.id).filter((id) => !mine.has(id));
    if (clash.length) {
      const [taken] = await conn.query('SELECT id FROM bot_nodes WHERE id IN (?)', [clash]);
      const takenSet = new Set(taken.map((r) => r.id));
      for (const n of nodes) {
        if (takenSet.has(n.id)) { const nid = uuid(); idMap[n.id] = nid; n.id = nid; }
      }
      for (const e of edges) { if (idMap[e.from_node_id]) e.from_node_id = idMap[e.from_node_id]; if (idMap[e.to_node_id]) e.to_node_id = idMap[e.to_node_id]; }
    }
    const keep = new Set(nodes.map((n) => n.id));
    const drop = [...mine].filter((id) => !keep.has(id));
    if (drop.length) await conn.query('DELETE FROM bot_nodes WHERE id IN (?)', [drop]);
    await conn.query('DELETE FROM bot_edges WHERE bot_id=?', [bot.id]);
    for (const n of nodes) {
      const vals = [n.node_type, n.name, n.pos_x, n.pos_y, n.msg_type, n.body || null, n.footer || null, n.media_url || null, n.list_button_text || null, n.webhook_url || null,
        n.ai_instructions || null, n.ai_knowledge || null, n.ai_history, n.ai_source_id || null, n.is_fallback ? 1 : 0, n.cond_join, n.switch_field, ...EXTRA_COLS.map((k) => (n[k] === '' ? null : n[k]))];
      if (mine.has(n.id)) {
        await conn.query(`UPDATE bot_nodes SET ${COLS.map((c) => c + '=?').join(', ')} WHERE id=? AND bot_id=?`, [...vals, n.id, bot.id]);
        for (const t of ['bot_node_options', 'bot_node_conditions', 'bot_node_hours', 'bot_node_holidays']) await conn.query(`DELETE FROM ${t} WHERE node_id=?`, [n.id]);
      } else {
        await conn.query(`INSERT INTO bot_nodes (${COLS.join(', ')}, id, bot_id) VALUES (${COLS.map(() => '?').join(',')},?,?)`, [...vals, n.id, bot.id]);
      }
      for (const h of n.hours) await conn.query('INSERT INTO bot_node_hours (id, node_id, day_of_week, open_time, close_time) VALUES (?,?,?,?,?)', [uuid(), n.id, h.day, h.open, h.close]);
      for (const d of n.holidays) await conn.query('INSERT INTO bot_node_holidays (id, node_id, holiday_date) VALUES (?,?,?)', [uuid(), n.id, d]);
      for (const c of n.conds) {
        await conn.query('INSERT INTO bot_node_conditions (id, node_id, sort_order, field, operator, value, label) VALUES (?,?,?,?,?,?,?)', [c.id, n.id, c.sort_order, c.field, c.operator, c.value || null, c.label || null]);
      }
      for (const o of n.options) {
        await conn.query('INSERT INTO bot_node_options (id, node_id, kind, sort_order, label, value, description) VALUES (?,?,?,?,?,?,?)', [uuid(), n.id, o.kind, o.sort_order, o.label, o.value, o.description]);
      }
    }
    for (const e of edges) {
      await conn.query('INSERT INTO bot_edges (id, bot_id, from_node_id, to_node_id, match_type, match_value, sort_order) VALUES (?,?,?,?,?,?,?)',
        [e.id, bot.id, e.from_node_id, e.to_node_id, e.match_type, e.match_value || null, e.sort_order]);
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally { conn.release(); }
  invalidate(bot.device_id);
  const fresh = await one('SELECT * FROM bots WHERE id=?', [bot.id]);
  const cfg = await loadCfg(fresh);
  return { idMap, issues: analyze(cfg) };
}

// Graf dari DB -> bentuk yang dipakai editor
async function graphOf(bot) {
  const cfg = await loadCfg(bot);
  const nodes = [...cfg.nodes.values()].map((n) => ({
    id: n.id, type: n.node_type, name: n.name, x: n.pos_x, y: n.pos_y, msg_type: n.msg_type, body: n.body || '', footer: n.footer || '',
    media_url: n.media_url || '', list_button_text: n.list_button_text || '', webhook_url: n.webhook_url || '',
    ai_instructions: n.ai_instructions || '', ai_knowledge: n.ai_knowledge || '', ai_history: n.ai_history || 8, ai_source_id: n.ai_source_id || '', is_fallback: !!n.is_fallback,
    options: n.options.map((o) => ({ label: o.label, value: o.value, description: o.description || '' })),
    cond_join: n.cond_join || 'and', switch_field: n.switch_field || 'pesan',
    conds: (n.conds || []).map((c) => ({ id: c.id, field: c.field, operator: c.operator, value: c.value || '', label: c.label || '' })),
    hours: n.hours || [], holidays: n.holidays || [], ...Object.fromEntries(EXTRA_COLS.map((k) => [k, n[k] == null ? EXTRA[k].def : n[k]])),
  }));
  const edges = [];
  for (const l of cfg.edges.values()) for (const e of l) edges.push({ id: e.id, from: e.from_node_id, to: e.to_node_id, match_type: e.match_type, match_value: e.match_value || '' });
  return { nodes, edges, issues: analyze(cfg) };
}

// ---------- bot baru + templat contoh (bahasa mengikuti antarmuka pembuatnya) ----------
const STARTER = {
  id: {
    bot: 'Asisten', fallback: 'Maaf, saya belum paham maksud Anda 🙏 Silakan pilih salah satu menu berikut.',
    handoff: 'Baik, kami hubungkan Anda dengan tim kami. Mohon ditunggu ya 🙏',
    release: 'Terima kasih sudah menghubungi kami 🙏 Ada lagi yang bisa dibantu? Ketik *menu* untuk melihat pilihan.',
    start: 'Mulai', glob: 'Kata kunci global', menu: 'Menu utama', harga: 'Info harga', info: 'Jam buka', cs: 'Hubungi CS',
    hello: 'Halo {{nama}} 👋 Saya {{bot}}. Ada yang bisa kami bantu?', pick: 'Pilih salah satu',
    price: 'Daftar harga kami:\n• Produk A — Rp50.000\n• Produk B — Rp100.000\n\n(Ubah teks ini sesuai kebutuhan Anda)\n\nKetik *menu* untuk kembali.',
    hours: 'Kami buka setiap hari pukul 08.00–21.00.\n\n(Ubah teks ini sesuai kebutuhan Anda)\n\nKetik *menu* untuk kembali.',
    opts: ['Harga', 'Jam buka', 'Hubungi CS'], kwMenu: 'menu|0|mulai', kwCs: 'admin|cs|operator|manusia',
  },
  en: {
    bot: 'Assistant', fallback: "Sorry, I didn't get that 🙏 Please pick one of the options below.",
    handoff: "Okay, I'm connecting you with our team. Please hold on 🙏",
    release: 'Thanks for contacting us 🙏 Anything else? Type *menu* to see the options.',
    start: 'Start', glob: 'Global keywords', menu: 'Main menu', harga: 'Pricing', info: 'Opening hours', cs: 'Talk to us',
    hello: "Hi {{nama}} 👋 I'm {{bot}}. How can we help?", pick: 'Pick one',
    price: 'Our prices:\n• Product A — $10\n• Product B — $20\n\n(Replace this text with your own)\n\nType *menu* to go back.',
    hours: 'We are open every day from 08:00 to 21:00.\n\n(Replace this text with your own)\n\nType *menu* to go back.',
    opts: ['Pricing', 'Opening hours', 'Talk to us'], kwMenu: 'menu|0|start|hi', kwCs: 'agent|human|support|operator',
  },
};
async function createBot(user, device, lang) {
  const T = STARTER[lang] || STARTER.id;
  const id = uuid();
  await q(`INSERT INTO bots (id, user_id, device_id, name, bot_name, fallback_mode, fallback_text, miss_limit, handoff_text, release_text)
    VALUES (?,?,?,?,?,'repeat',?,3,?,?)`, [id, user.id, device.id, ('Bot ' + device.name).slice(0, 80), T.bot, T.fallback, T.handoff, T.release]);
  const N = { start: uuid(), glob: uuid(), menu: uuid(), harga: uuid(), info: uuid(), cs: uuid() };
  const node = (key, type, name, x, y, f = {}) => q(
    'INSERT INTO bot_nodes (id, bot_id, node_type, name, pos_x, pos_y, msg_type, body, footer) VALUES (?,?,?,?,?,?,?,?,?)',
    [N[key], id, type, name, x, y, f.msg_type || 'text', f.body || null, f.footer || null]);
  await node('start', 'start', T.start, 40, 120);
  await node('glob', 'global', T.glob, 40, 330);
  await node('menu', 'message', T.menu, 330, 90, { msg_type: 'buttons', body: T.hello, footer: T.pick });
  await node('harga', 'message', T.harga, 660, 0, { body: T.price });
  await node('info', 'message', T.info, 660, 190, { body: T.hours });
  await node('cs', 'handoff', T.cs, 660, 380, { body: '' });
  const opts = ['harga', 'info', 'cs'].map((v, i) => [T.opts[i], v]);
  for (let i = 0; i < opts.length; i++) {
    await q("INSERT INTO bot_node_options (id, node_id, kind, sort_order, label, value) VALUES (?,?,'button',?,?,?)", [uuid(), N.menu, i, opts[i][0], opts[i][1]]);
  }
  const edge = (a, b, mt, mv, so) => q('INSERT INTO bot_edges (id, bot_id, from_node_id, to_node_id, match_type, match_value, sort_order) VALUES (?,?,?,?,?,?,?)', [uuid(), id, N[a], N[b], mt, mv || null, so]);
  await edge('start', 'menu', 'any', null, 0);
  await edge('glob', 'menu', 'equals', T.kwMenu, 0);
  await edge('glob', 'cs', 'equals', T.kwCs, 1);
  await edge('menu', 'harga', 'option', 'harga', 0);
  await edge('menu', 'info', 'option', 'info', 1);
  await edge('menu', 'cs', 'option', 'cs', 2);
  invalidate(device.id);
  return one('SELECT * FROM bots WHERE id=?', [id]);
}

// ---------- konteks pelanggan (state tiap nomor) ----------
const chains = new Map();
function serial(key, fn) {
  const prev = chains.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  chains.set(key, next);
  next.finally(() => { if (chains.get(key) === next) chains.delete(key); }).catch(() => {});
  return next;
}

const aiHits = new Map();
function aiAllowed(key) {
  const now = Date.now();
  const arr = (aiHits.get(key) || []).filter((t) => now - t < 3600e3);
  if (arr.length >= 20) { aiHits.set(key, arr); return false; }
  arr.push(now); aiHits.set(key, arr);
  return true;
}

async function contactRow(deviceId, key) {
  return one(`SELECT c.*, u.name AS assigned_name, TIMESTAMPDIFF(MINUTE, c.last_activity_at, NOW()) AS idle_min
    FROM bot_contacts c LEFT JOIN users u ON u.id=c.assigned_to WHERE c.device_id=? AND c.contact_key=?`, [deviceId, key]);
}

async function emitContact(userId, deviceId, key) {
  const c = await contactRow(deviceId, key);
  if (!c) return;
  rt.user(userId, 'bot:contact', { device_id: deviceId, key, mode: c.mode, needs_cs: !!c.needs_cs, assigned_to: c.assigned_to, assigned_name: c.assigned_name, reason: c.handoff_reason });
}

async function upsertContact(userId, deviceId, key, name) {
  await q('INSERT IGNORE INTO bot_contacts (id, user_id, device_id, contact_key, contact_name) VALUES (?,?,?,?,?)', [uuid(), userId, deviceId, key, name || null]);
}

async function deliver(user, device, chatJid, payloads) {
  const msgSvc = require('./messages');
  // urutan kirim dijaga lewat created_at: mulai setelah pesan antrean terakhir ke kontak yang sama
  let i = 0;
  try {
    const last = await one("SELECT TIMESTAMPDIFF(SECOND, NOW(), MAX(created_at)) AS ahead FROM messages WHERE device_id=? AND direction='out' AND status='queued' AND remote_jid=?", [device.id, chatJid]);
    if (last && last.ahead !== null && Number(last.ahead) >= 0) i = Number(last.ahead) + 1;
  } catch (_) { /* abaikan, urutan default */ }
  for (const p of payloads) {
    if (p.type === '_wait') { i += Number(p.seconds) || 0; continue; }
    try {
      await msgSvc.createOutgoing(user, { device_id: device.id, to: chatJid, ...p }, { source: 'bot', allowOffline: true, offsetSec: i });
      i += 1;
    } catch (e) {
      console.warn('[bot] gagal mengirim balasan:', e.message);
      break;
    }
  }
}

async function postWebhook(node, ctx, cfg, device, ev) {
  if (!isSafeWebhookUrl(node.webhook_url)) throw new Error('URL webhook tidak aman');
  const res = await require('../utils/safeUrl').safeRequest(node.webhook_url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'SendWA-Bot/1.0' },
    timeoutMs: 6000,
    maxBytes: 256 * 1024,
    body: JSON.stringify({
      event: 'bot.webhook', node: node.name || null, device_id: device ? device.id : null, from: ev ? ev.phone || ev.key : null, name: ctx.input.name || null,
      message: ctx.input.text || '', button_id: ctx.input.reply || null, fields: ctx.state.vars || {}, labels: ctx.state.labels || [], timestamp: new Date().toISOString(),
    }),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  try { const d = JSON.parse(res.body.toString('utf8')); return d && typeof d === 'object' ? d : null; } catch { return null; }
}

// Chat @lid tanpa nomor asli pada satu pesan: pakai nomor yang pernah terlihat untuk chat yang sama,
// supaya satu pelanggan tidak terpecah menjadi dua sesi (nomor vs ID internal WhatsApp).
async function knownPhone(deviceId, chatJid) {
  if (!chatJid || !String(chatJid).endsWith('@lid')) return null;
  const r = await one('SELECT remote_phone FROM messages WHERE device_id=? AND remote_jid=? AND remote_phone IS NOT NULL ORDER BY created_at DESC LIMIT 1', [deviceId, chatJid]);
  return r ? r.remote_phone : null;
}

// Pesan masuk dari pelanggan. Mengembalikan true bila bot mengurus perangkat ini (auto-reply lama dilewati).
async function handleIncoming(device, ev) {
  if (ev.group) return false;
  const cfg = await cfgForDevice(device.id);
  if (!cfg || !cfg.bot.is_active) return false;
  // mode tes: nomor lain diabaikan (bot tetap memegang device, auto-reply lama tidak jalan)
  if (cfg.bot.test_mode && !(cfg.testNumbers && cfg.testNumbers.has(ev.key))) return true;
  await serial(device.id + ':' + ev.key, () => processIncoming(device, cfg, ev));
  return true;
}

async function processIncoming(device, cfg, ev, timeout = false) {
  const bot = cfg.bot;
  if (!timeout) await upsertContact(device.user_id, device.id, ev.key, ev.name);
  let c = await contactRow(device.id, ev.key);

  if (c.mode === 'human') {
    const back = Number(bot.human_return_hours) > 0 && Number(c.idle_min) >= Number(bot.human_return_hours) * 60;
    if (!back) {
      await q('UPDATE bot_contacts SET last_activity_at=NOW(), contact_name=COALESCE(?, contact_name) WHERE id=?', [ev.name || null, c.id]);
      await emitContact(device.user_id, device.id, ev.key);
      return;
    }
    await q("UPDATE bot_contacts SET mode='bot', node_id=NULL, miss_count=0, needs_cs=0, assigned_to=NULL, handoff_reason=NULL, human_since=NULL WHERE id=?", [c.id]);
    c = { ...c, mode: 'bot', node_id: null, miss_count: 0 };
  } else if (!timeout && Number(c.idle_min) >= Number(bot.idle_minutes || 30)) {
    c = { ...c, mode: 'bot', node_id: null, miss_count: 0 };
  }

  const user = await one('SELECT * FROM users WHERE id=?', [device.user_id]);
  if (!user || user.status !== 'active') return;

  // pengaman: jangan terjebak saling balas dengan bot/nomor otomatis lain
  const recent = await one("SELECT COUNT(*) AS n FROM messages WHERE device_id=? AND direction='out' AND source='bot' AND (remote_phone=? OR remote_jid=?) AND created_at >= NOW() - INTERVAL 10 MINUTE", [device.id, ev.key, ev.chatJid]);
  if (Number(recent.n) >= 40) {
    await q("UPDATE bot_contacts SET mode='human', needs_cs=0, handoff_reason='loop', human_since=NOW(), last_activity_at=NOW() WHERE id=?", [c.id]);
    await emitContact(device.user_id, device.id, ev.key);
    return;
  }

  const person = await contacts.touch(device.user_id, ev.key, ev.name || c.contact_name);
  const input = { timeout, media_url: ev.mediaUrl || null, text: ev.parsed.body || '', reply: ev.parsed.reply || null, type: ev.parsed.type, name: person.name || ev.name || c.contact_name || '', phone: /^\d{8,15}$/.test(ev.key) ? ev.key : '' };
  const aiModels = await ai.modelsFor(bot.id);
  const aiReady = ai.hasUsable(aiModels);
  const io = {
    buttons: true,
    aiReady,
    ai: async (inp, vars, node) => {
      if (!aiReady) return { error: 'Belum ada model AI yang aktif' };
      if (!aiAllowed(device.id + ':' + ev.key)) return { error: 'Batas pemakaian AI per pelanggan (20/jam) tercapai' };
      const n = num(node && node.ai_history, 2, 20, 8);
      const rows = await q(`SELECT direction, message_type, body FROM messages WHERE device_id=? AND (remote_phone=? OR remote_jid=?)
        ORDER BY created_at DESC, id DESC LIMIT ?`, [device.id, ev.key, ev.chatJid, n]);
      const history = rows.reverse().map((m) => ({ role: m.direction === 'in' ? 'user' : 'assistant', text: m.body || `[${m.message_type}]` }));
      if (!history.length || history[history.length - 1].role !== 'user') history.push({ role: 'user', text: inp.text || '[pesan]' });
      return ai.reply(bot, aiModels, node, history, vars);
    },
    webhook: (node, ctx) => postWebhook(node, ctx, cfg, device, ev),
    saveEntry: (node, data) => require('./forms').add(device.user_id, device.id, { key: ev.key, name: input.name }, node.form_name, data),
    findEntry: (no) => require('./forms').find(device.user_id, no),
  };

  const res = await engine.runStep(cfg, { mode: c.mode, nodeId: c.node_id, miss: c.miss_count, vars: await contacts.fieldsOf(person.id), labels: (await contacts.labelsOf(person.id)).map((l) => l.name) }, input, io);
  await contacts.applyEvents(device.user_id, person.id, res.events);
  const st = res.state;
  const hand = res.events.find((e) => e.type === 'handoff');
  if (hand) {
    await q("UPDATE bot_contacts SET mode='human', timeout_at=NULL, node_id=NULL, miss_count=0, needs_cs=1, handoff_reason=?, assigned_to=NULL, human_since=NOW(), last_activity_at=NOW(), contact_name=COALESCE(?, contact_name) WHERE id=?", [hand.reason, ev.name || null, c.id]);
    rt.user(device.user_id, 'bot:handoff', { device_id: device.id, key: ev.key, name: ev.name || c.contact_name || null, reason: hand.reason });
  } else {
    const tries = timeout ? Number(c.timeout_count) + 1 : 0;
    const mins = tries < MAX_TIMEOUTS && !person.opted_out ? Number(st.timeout) || 0 : 0;
    await q('UPDATE bot_contacts SET mode=?, node_id=?, miss_count=?, timeout_at=IF(?>0, NOW() + INTERVAL ? MINUTE, NULL), timeout_count=?, last_activity_at=NOW(), contact_name=COALESCE(?, contact_name) WHERE id=?', [st.mode, st.nodeId, st.miss, mins, mins, tries, ev.name || null, c.id]);
  }
  await emitContact(device.user_id, device.id, ev.key);
  console.log(`[bot] ${String(device.id).slice(0, 8)} ${ev.key} sebelum=${c.mode}:${c.node_id ? String(c.node_id).slice(0, 8) : '-'} sesudah=${st.mode}:${st.nodeId ? String(st.nodeId).slice(0, 8) : '-'} balasan=${res.out.length}${res.events.filter((e) => e.type === 'note').map((e) => ' | ' + e.text).join('')}`);
  await deliver(user, device, ev.chatJid, res.out);
  await countVisits(res.path).catch((e) => console.warn('[bot] statistik:', e.message));
}

// Berapa kali tiap kotak dilewati per hari (angka di kanvas)
async function countVisits(path) {
  for (const id of new Set(path)) await q('INSERT INTO bot_node_stats (node_id, stat_date, visits) SELECT id, CURDATE(), ? FROM bot_nodes WHERE id=? ON DUPLICATE KEY UPDATE visits=visits+VALUES(visits)', [path.filter((x) => x === id).length, id]);
}
async function stats(bot, days) {
  const d = num(days, 1, 90, 7);
  const rows = await q('SELECT s.node_id, SUM(s.visits) AS n FROM bot_node_stats s JOIN bot_nodes b ON b.id=s.node_id WHERE b.bot_id=? AND s.stat_date > CURDATE() - INTERVAL ? DAY GROUP BY s.node_id', [bot.id, d]);
  return Object.fromEntries(rows.map((r) => [r.node_id, Number(r.n)]));
}

// Pelanggan tidak membalas sampai batas waktu kotak -> jalankan jalur "Tidak dibalas" (dipanggil scheduler)
async function runTimeouts() {
  // terlambat lebih dari 1 jam (server sempat mati): lewati, tindak lanjut yang basi membingungkan pelanggan
  await q('UPDATE bot_contacts SET timeout_at=NULL WHERE timeout_at < NOW() - INTERVAL 60 MINUTE');
  const due = await q("SELECT id, device_id, contact_key FROM bot_contacts WHERE timeout_at <= NOW() AND mode<>'human' AND node_id IS NOT NULL ORDER BY timeout_at LIMIT 200");
  for (const r of due) {
    await serial(r.device_id + ':' + r.contact_key, async () => {
      const claim = await q("UPDATE bot_contacts SET timeout_at=NULL WHERE id=? AND timeout_at <= NOW() AND mode<>'human' AND node_id IS NOT NULL", [r.id]);
      if (!claim.affectedRows) return;
      const cfg = await cfgForDevice(r.device_id);
      const device = await one('SELECT * FROM devices WHERE id=?', [r.device_id]);
      if (!device || !cfg || !cfg.bot.is_active || (cfg.bot.test_mode && !(cfg.testNumbers && cfg.testNumbers.has(r.contact_key)))) return;
      const last = await one("SELECT remote_jid FROM messages WHERE device_id=? AND direction='in' AND (remote_phone=? OR remote_jid=?) ORDER BY created_at DESC LIMIT 1", [r.device_id, r.contact_key, r.contact_key]);
      const chatJid = last ? last.remote_jid : require('../utils/helpers').toJid(r.contact_key);
      if (chatJid) await processIncoming(device, cfg, { key: r.contact_key, chatJid, name: null, parsed: { body: '', type: 'timeout' } }, true);
    }).catch((e) => console.error('[bot] tindak lanjut:', e.message));
  }
}

// Pesan keluar dari HP pemilik (bukan lewat dashboard/API) -> bot berhenti untuk kontak ini
async function phoneReplied(device, key) {
  const bot = await one('SELECT id FROM bots WHERE device_id=?', [device.id]);
  if (!bot) return;
  await serial(device.id + ':' + key, async () => {
    await upsertContact(device.user_id, device.id, key, null);
    const c = await contactRow(device.id, key);
    if (c.mode === 'human') { await q('UPDATE bot_contacts SET last_activity_at=NOW() WHERE id=?', [c.id]); return; }
    await q("UPDATE bot_contacts SET mode='human', node_id=NULL, miss_count=0, needs_cs=0, handoff_reason='phone', assigned_to=NULL, human_since=NOW(), last_activity_at=NOW() WHERE id=?", [c.id]);
    await emitContact(device.user_id, device.id, key);
  });
}

// Ambil alih manual oleh pemilik/CS
async function takeover(userId, deviceId, key, actorId) {
  const dev = await one('SELECT id FROM devices WHERE id=? AND user_id=?', [deviceId, userId]);
  if (!dev) throw httpError(404, 'Device tidak ditemukan');
  await serial(deviceId + ':' + key, async () => {
    await upsertContact(userId, deviceId, key, null);
    await q("UPDATE bot_contacts SET handoff_reason=IF(mode='human', handoff_reason, 'manual'), human_since=IF(mode='human', human_since, NOW()), mode='human', node_id=NULL, miss_count=0, needs_cs=0, assigned_to=?, last_activity_at=NOW() WHERE device_id=? AND contact_key=?", [actorId, deviceId, key]);
  });
  await emitContact(userId, deviceId, key);
}

// Kembalikan ke bot (opsional kirim pesan penutup)
async function release(userId, deviceId, key, notify) {
  const dev = await one('SELECT * FROM devices WHERE id=? AND user_id=?', [deviceId, userId]);
  if (!dev) throw httpError(404, 'Device tidak ditemukan');
  await serial(deviceId + ':' + key, async () => {
    await q("UPDATE bot_contacts SET mode='bot', node_id=NULL, miss_count=0, needs_cs=0, assigned_to=NULL, handoff_reason=NULL, human_since=NULL, last_activity_at=NOW() WHERE device_id=? AND contact_key=?", [deviceId, key]);
  });
  const bot = await one('SELECT * FROM bots WHERE device_id=?', [deviceId]);
  if (notify && bot && bot.release_text) {
    const user = await one('SELECT * FROM users WHERE id=?', [userId]);
    const { toJid } = require('../utils/helpers');
    const jid = toJid(key) || key;
    await deliver(user, dev, jid, [{ type: 'text', text: engine.render(bot.release_text, { nama: '', nomor: /^\d+$/.test(key) ? key : '', bot: bot.bot_name || '', pesan: '' }).trim() }]);
  }
  await emitContact(userId, deviceId, key);
}

// Pemilik/CS mengirim pesan dari dashboard -> bot ikut berhenti untuk kontak itu
async function agentSent(userId, deviceId, key, actorId) {
  const bot = await one('SELECT id FROM bots WHERE device_id=?', [deviceId]);
  if (!bot || !key) return;
  await serial(deviceId + ':' + key, async () => {
    await upsertContact(userId, deviceId, key, null);
    await q("UPDATE bot_contacts SET handoff_reason=IF(mode='human', handoff_reason, 'manual'), human_since=IF(mode='human', human_since, NOW()), assigned_to=IF(mode='human', COALESCE(assigned_to, ?), ?), mode='human', node_id=NULL, miss_count=0, needs_cs=0, last_activity_at=NOW() WHERE device_id=? AND contact_key=?", [actorId, actorId, deviceId, key]);
  });
  await emitContact(userId, deviceId, key);
}

// Info kontak untuk daftar chat: Map "deviceId|key" -> baris
async function contactMap(userId) {
  const rows = await q(`SELECT c.device_id, c.contact_key, c.mode, c.needs_cs, c.assigned_to, c.handoff_reason, u.name AS assigned_name
    FROM bot_contacts c LEFT JOIN users u ON u.id=c.assigned_to WHERE c.user_id=? AND (c.mode<>'bot' OR c.needs_cs=1 OR c.node_id IS NOT NULL)`, [userId]);
  return new Map(rows.map((r) => [r.device_id + '|' + r.contact_key, r]));
}

// ---------- simulator ----------
async function simulate(bot, graph, state, input, history, lang) {
  const { nodes, edges } = normalizeGraph(graph);
  const aiModels = await ai.modelsFor(bot.id);
  const aiReady = ai.hasUsable(aiModels);
  const cfg = buildCfg(bot, nodes, edges, aiReady);
  const io = {
    buttons: true, aiReady,
    ai: async (inp, vars, node) => {
      if (!aiReady) return { error: 'Belum ada model AI yang aktif' };
      const h = (Array.isArray(history) ? history : []).slice(-20).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', text: cut(m.text, 1000) }));
      h.push({ role: 'user', text: inp.text || '[pesan]' });
      return ai.reply(bot, aiModels, node, h, vars);
    },
    saveEntry: async () => 'TCONTOH1',
    findEntry: (no) => require('./forms').find(bot.user_id, no),
    webhook: async (node) => { throw new Error(`simulasi: webhook ke ${node.webhook_url || '(URL kosong)'} tidak dipanggil`); },
  };
  const st = { mode: ['bot', 'ai'].includes(state && state.mode) ? state.mode : 'bot', nodeId: state && cfg.nodes.has(state.nodeId) ? state.nodeId : null, miss: num(state && state.miss, 0, 99, 0), vars: {}, labels: (Array.isArray(state && state.labels) ? state.labels : []).slice(0, 30).map((x) => cut(x, 40)) };
  for (const [k, v] of Object.entries((state && state.vars) || {}).slice(0, 60)) if (F.VAR_RE.test(k) && !F.SYSTEM_VARS.includes(k)) st.vars[k] = cut(v, 1000);
  const res = await engine.runStep(cfg, st, { timeout: !!(input && input.timeout), media_url: input && input.media ? cfgApp.APP_URL + '/contoh.jpg' : null, text: cut(input && input.text, 1000), reply: input && input.reply ? cut(input.reply, 100) : null, type: input && input.media ? 'image' : 'text', name: cut(input && input.name, 60) || (lang === 'en' ? 'Customer' : 'Pelanggan'), phone: '' }, io);
  const node = res.state.nodeId ? cfg.nodes.get(res.state.nodeId) : null;
  return { out: res.out, events: res.events, state: res.state, path: res.path, node_name: node ? (node.name || node.node_type) : null };
}

module.exports = {
  knownPhone, buildCfg, normalizeGraph, analyze, checkGraph, saveGraph, graphOf, createBot, loadCfg, cfgForDevice, invalidate, stats, runTimeouts, handleIncoming, phoneReplied,
  takeover, release, agentSent, contactMap, contactRow, simulate, emitContact, NODE_TYPES,
};

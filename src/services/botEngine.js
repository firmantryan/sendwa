// Mesin bot: murni logika (tanpa database / WhatsApp), sehingga bisa dipakai bot sungguhan dan simulator.
//
// cfg   = { bot, nodes: Map(id -> node{..., options[], conds[]}), edges: Map(fromId -> edge[] terurut), globals: node[], start: node|null }
// state = { mode: 'bot'|'ai'|'human', nodeId, miss, vars: {data pelanggan}, labels: [nama label] }
// input = { text, reply (id tombol/baris), type, name, phone, media_url, timeout (true = pelanggan diam terlalu lama) }
// io    = { aiReady, now() -> ms (opsional, untuk tes), buttons (boleh kirim tombol asli), ai(input, vars, nodeAI) -> {text, handoff, notes}|{error, notes}, webhook(node, ctx) -> {reply, vars}|null,
//         saveEntry(node, data) -> no tiket, findEntry(no) -> {status, note}|null, rand() (untuk tes) }
// Hasil = { out: [payload | {type:'_wait', seconds}], events: [{type:'handoff'|'note'|'var'|'label', ...}], state (termasuk timeout menit), path: [id kotak yang dilewati] }

const F = require('./botFields');

const MAX_DEPTH = 40;
const MAX_OUT = 10; // paling banyak pesan dalam satu giliran
const DEFAULT_FALLBACK = 'Maaf, saya belum paham maksud Anda 🙏';
const DEFAULT_HANDOFF = 'Baik, kami hubungkan Anda dengan tim kami. Mohon ditunggu ya 🙏';

const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim();
const alts = (v) => String(v || '').split(/[|\n]/).map(norm).filter(Boolean);

// Pola regex yang berpotensi membuat server macet (kuantor bersarang) ditolak
function safeRegex(src) {
  const s = String(src || '');
  if (!s || s.length > 120) return null;
  if (/\([^)]*[+*][^)]*\)[+*{]/.test(s) || /\([^)]*\|[^)]*\)[+*{]/.test(s)) return null;
  try { return new RegExp(s, 'i'); } catch { return null; }
}

// ---------- kondisi untuk node IF / Switch ----------
const HARI = ['minggu', 'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu'];
const localNow = (io) => new Date((io && typeof io.now === 'function' ? io.now() : Date.now()) + require('../config').UTC_OFFSET_MS); // pakai getUTC*
const toMinutes = (s) => {
  const m = String(s == null ? '' : s).trim().match(/^(\d{1,2})[:.](\d{2})$/) || String(s == null ? '' : s).trim().match(/^(\d{1,2})$/);
  if (!m) return null;
  const h = Number(m[1]); const mi = m[2] != null ? Number(m[2]) : 0;
  return h > 23 || mi > 59 ? null : h * 60 + mi;
};

// Nilai yang diperiksa untuk satu bidang
function fieldValue(field, input, io) {
  if (String(field).startsWith('var:')) return norm((input.vars || {})[String(field).slice(4)]);
  switch (field) {
    case 'nama': return norm(input.name);
    case 'nomor': return String(input.phone || '').replace(/\D/g, '');
    case 'tipe': return norm(input.type || 'text');
    case 'jam': { const d = localNow(io); return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0'); }
    case 'hari': return HARI[localNow(io).getUTCDay()];
    default: return norm(input.text); // 'pesan'
  }
}

// Satu kondisi { operator, value } terhadap nilai bidang
function condMatches(field, operator, value, input, io) {
  if (field === 'label') {
    const has = alts(value).some((a) => (input.labels || []).some((l) => norm(l) === a));
    return operator === 'not_equals' ? !has : has;
  }
  const fv = fieldValue(field, input, io);
  const clean = (x) => (field === 'hari' ? String(x).replace(/[^a-z]/g, '') : x);
  const list = alts(value).map(clean);
  const fvc = clean(fv);
  const numOf = (x) => (field === 'jam' ? toMinutes(x) : (Number.isFinite(Number(String(x).replace(',', '.'))) && String(x).trim() !== '' ? Number(String(x).replace(',', '.')) : null));
  switch (operator) {
    case 'equals': return list.includes(fvc);
    case 'not_equals': return !list.includes(fvc);
    case 'contains': return !!fvc && list.some((a) => fvc.includes(a));
    case 'not_contains': return !list.some((a) => fvc.includes(a));
    case 'starts_with': return !!fvc && list.some((a) => fvc.startsWith(a));
    case 'ends_with': return !!fvc && list.some((a) => fvc.endsWith(a));
    case 'regex': { const re = safeRegex(value); return !!re && !!fv && re.test(fv.slice(0, 500)); }
    case 'empty': return !fv;
    case 'not_empty': return !!fv;
    case 'between': case 'not_between': {
      const m = String(value || '').split(/\s*(?:-|–|—|sampai|s\/d)\s*/);
      const a = numOf(m[0]); const b = numOf(m[1]); const x = numOf(fv);
      if (a == null || b == null || x == null) return false;
      const inside = a <= b ? (x >= a && x <= b) : (x >= a || x <= b); // jam lewat tengah malam: 21:00-06:00
      return operator === 'between' ? inside : !inside;
    }
    case 'gt': case 'lt': {
      const a = numOf(value); const x = numOf(fv);
      if (a == null || x == null) return false;
      return operator === 'gt' ? x > a : x < a;
    }
    default: return false;
  }
}

// Validasi satu kondisi untuk pemeriksaan alur; mengembalikan teks masalah atau null
function condIssue(field, c) {
  const op = c.operator;
  const v = String(c.value || '').trim();
  if (op === 'empty' || op === 'not_empty') return null;
  if (!v) return 'nilai yang dibandingkan masih kosong';
  if (op === 'regex' && !safeRegex(v)) return 'pola regex tidak valid atau terlalu berat';
  const isNum = (x) => (field === 'jam' ? toMinutes(x) != null : (String(x).trim() !== '' && Number.isFinite(Number(String(x).replace(',', '.')))));
  if (op === 'between' || op === 'not_between') {
    const m = v.split(/\s*(?:-|–|—|sampai|s\/d)\s*/);
    if (m.length !== 2 || !isNum(m[0]) || !isNum(m[1])) return field === 'jam' ? 'format jam harus seperti 08:00-21:00' : 'format harus seperti 1-5';
  }
  if ((op === 'gt' || op === 'lt') && !isNum(v)) return field === 'jam' ? 'format jam harus seperti 17:00' : 'harus berupa angka';
  return null;
}

// IF: semua kondisi (DAN) atau salah satu (ATAU). Tanpa kondisi = tidak terpenuhi.
function ifResult(node, input, io) {
  const conds = node.conds || [];
  if (!conds.length) return false;
  const test = (c) => condMatches(c.field || 'pesan', c.operator, c.value, input, io);
  return node.cond_join === 'or' ? conds.some(test) : conds.every(test);
}

// Switch: kasus pertama yang cocok (urut dari atas)
function switchCase(node, input, io) {
  for (const c of node.conds || []) if (condMatches(node.switch_field || 'pesan', c.operator, c.value, input, io)) return c;
  return null;
}

const p2 = (n) => String(n).padStart(2, '0');
function vars(cfg, input, custom, io) {
  const d = localNow(io); const h = d.getUTCHours();
  return {
    ...(custom || {}),
    nama: input.name || '', nomor: input.phone || '', bot: cfg.bot.bot_name || cfg.bot.name || 'Asisten', pesan: String(input.text || ''),
    jam: p2(h) + ':' + p2(d.getUTCMinutes()), tanggal: p2(d.getUTCDate()) + '/' + p2(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear(), hari: EN() ? ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getUTCDay()] : HARI[d.getUTCDay()],
    sapaan: EN() ? (h < 4 ? 'evening' : h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening') : h < 4 ? 'malam' : h < 11 ? 'pagi' : h < 15 ? 'siang' : h < 18 ? 'sore' : 'malam',
  };
}

// Jam buka: di dalam salah satu rentang hari ini (atau rentang kemarin yang melewati tengah malam) dan bukan hari libur
function isOpen(node, io) {
  const d = localNow(io);
  const ymd = (x) => x.toISOString().slice(0, 10);
  const off = new Set(node.holidays || []);
  const now = d.getUTCHours() * 60 + d.getUTCMinutes();
  const day = d.getUTCDay();
  const yest = new Date(d.getTime() - 86400e3);
  for (const h of node.hours || []) {
    const a = toMinutes(h.open); const b = toMinutes(h.close);
    if (h.day === day && !off.has(ymd(d)) && (a < b ? now >= a && now < b : now >= a)) return true;
    if (a > b && h.day === (day + 6) % 7 && !off.has(ymd(yest)) && now < b) return true;
  }
  return false;
}

// Periksa jawaban pelanggan untuk kotak Tanya; null = tidak valid
function parseAnswer(type, input) {
  const t = String(input.text || '').trim();
  switch (type) {
    case 'media': return input.media_url || null;
    case 'number': {
      const m = t.replace(/^rp\.?\s*/i, '').replace(/\s/g, '');
      if (!/^-?\d{1,3}([.,]\d{3})+$/.test(m) && !/^-?\d{1,15}([.,]\d{1,4})?$/.test(m)) return null;
      return /^-?\d{1,3}([.,]\d{3})+$/.test(m) ? m.replace(/[.,]/g, '') : m.replace(',', '.');
    }
    case 'phone': { const d = require('../utils/helpers').normalizePhone(t); return /^[+\d\s().-]+$/.test(t) && /^\d{9,15}$/.test(d) ? d : null; }
    case 'email': return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(t) && t.length <= 190 ? t.toLowerCase() : null;
    case 'date': {
      const m = t.match(/^(\d{1,2})[\/. -](\d{1,2})[\/. -](\d{4})$/); const i = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      const [y, mo, d] = m ? [m[3], m[2], m[1]] : i ? [i[1], i[2], i[3]] : [];
      if (!y) return null;
      const x = new Date(Date.UTC(+y, +mo - 1, +d));
      return x.getUTCFullYear() === +y && x.getUTCMonth() === +mo - 1 && x.getUTCDate() === +d ? p2(d) + '/' + p2(mo) + '/' + y : null;
    }
    default: return t ? t.slice(0, 1000) : (input.media_url || null);
  }
}
const EN = () => require('../config').DEFAULT_LANG === 'en';
const ERROR_EN = {
  number: 'Please reply with a number only 🙏', phone: 'That phone number is not valid. Example: 081234567890', email: 'That email address is not valid. Example: name@email.com',
  date: 'That date is not valid. Example: 31/12/2026', media: 'Please send a photo or file 🙏', text: 'Please reply with text 🙏',
};
const DEFAULT_ERROR = {
  number: 'Mohon balas dengan angka saja ya 🙏', phone: 'Nomor HP belum benar. Contoh: 081234567890', email: 'Alamat email belum benar. Contoh: nama@email.com',
  date: 'Tanggal belum benar. Contoh: 31/12/2026', media: 'Mohon kirim foto atau berkasnya ya 🙏', text: 'Mohon balas dengan teks ya 🙏',
};
// {{nama_data}} yang belum terisi dikosongkan supaya pelanggan tidak melihat kode mentah
const render = (t, v) => String(t == null ? '' : t).replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(v, k) ? String(v[k] == null ? '' : v[k]) : F.VAR_RE.test(k) ? '' : m));

// Apakah edge ini cocok dengan pesan masuk?
function edgeMatches(edge, fromNode, input, text) {
  const v = edge.match_value;
  switch (edge.match_type) {
    case 'any': return fromNode.node_type !== 'global';
    case 'option': {
      if (!fromNode.options || !fromNode.options.length) return false;
      if (input.reply != null && input.reply !== '' && String(input.reply) === String(v)) return true;
      const opt = fromNode.options.find((o) => o.value === v);
      if (!opt) return false;
      if (text && text === norm(opt.label)) return true;
      if (/^\d{1,2}$/.test(text)) { const o = fromNode.options[Number(text) - 1]; return !!o && o.value === v; }
      return false;
    }
    case 'equals': return !!text && alts(v).includes(text);
    case 'contains': return !!text && alts(v).some((a) => text.includes(a));
    case 'starts_with': return !!text && alts(v).some((a) => text.startsWith(a));
    case 'regex': { const re = safeRegex(v); return !!re && !!text && re.test(text.slice(0, 500)); }
    default: return false;
  }
}

function findEdge(list, fromNode, input, text) {
  for (const e of list || []) if (edgeMatches(e, fromNode, input, text)) return e;
  return null;
}

// Isi pesan dari sebuah node. Bila tombol asli tidak tersedia, jadi teks bernomor.
function payloadOf(node, v, nativeButtons) {
  const body = render(node.body, v).slice(0, 4000);
  const footer = node.footer ? render(node.footer, v).slice(0, 60) : undefined;
  const opts = node.options || [];
  const numbered = () => `${body}\n\n${opts.map((o, i) => `${i + 1}. ${o.label}`).join('\n')}${footer ? `\n\n_${footer}_` : ''}`.trim();
  switch (node.msg_type) {
    case 'image': case 'video': case 'document': case 'audio':
      if (!node.media_url) return { type: 'text', text: body };
      return { type: node.msg_type, media_url: node.media_url, filename: node.media_filename || undefined, text: node.msg_type === 'audio' ? undefined : (body || undefined) };
    case 'buttons':
      if (!opts.length) return { type: 'text', text: body };
      if (!nativeButtons) return { type: 'text', text: numbered() };
      return { type: 'buttons', text: body, footer, buttons: opts.slice(0, 3).map((o) => ({ type: 'reply', label: o.label.slice(0, 20), value: o.value })) };
    case 'list':
      if (!opts.length) return { type: 'text', text: body };
      if (!nativeButtons) return { type: 'text', text: numbered() };
      return {
        type: 'list', text: body, footer, button_text: (node.list_button_text || 'Lihat pilihan').slice(0, 20),
        sections: [{ title: 'Pilihan', rows: opts.slice(0, 10).map((o) => ({ id: o.value, title: o.label.slice(0, 24), description: o.description || undefined })) }],
      };
    default:
      return { type: 'text', text: body };
  }
}

async function runStep(cfg, state, input, io) {
  const out = [];
  const events = [];
  const path = [];
  const st = { mode: state.mode || 'bot', nodeId: state.nodeId || null, miss: Number(state.miss) || 0, vars: { ...(state.vars || {}) }, labels: [...(state.labels || [])], timeout: 0 };
  const text = norm(input.text);
  const v = vars(cfg, input, st.vars, io);
  input.vars = v; input.labels = st.labels;
  const bot = cfg.bot;
  const setVar = (k, val) => {
    if (!F.VAR_RE.test(k) || F.SYSTEM_VARS.includes(k)) return;
    const x = String(val == null ? '' : val).slice(0, 1000);
    st.vars[k] = x; v[k] = x; events.push({ type: 'var', key: k, value: x });
  };
  const finish = () => {
    const n = st.nodeId && st.mode !== 'human' ? cfg.nodes.get(st.nodeId) : null;
    st.timeout = n && Number(n.timeout_minutes) > 0 && (cfg.edges.get(n.id) || []).some((e) => e.match_type === 'timeout') ? Number(n.timeout_minutes) : 0;
    return { out: out.slice(0, MAX_OUT * 2), events, state: st, path };
  };
  const sayText = (t) => { const s = render(t, v).trim(); if (s) out.push({ type: 'text', text: s.slice(0, 4000) }); };
  const handoff = (reason, customText, silent) => {
    if (!silent) sayText(customText || bot.handoff_text || DEFAULT_HANDOFF);
    events.push({ type: 'handoff', reason });
    st.mode = 'human'; st.nodeId = null; st.miss = 0;
  };

  let cur = st.nodeId ? cfg.nodes.get(st.nodeId) : null;
  if (!cur) { st.nodeId = null; if (st.mode !== 'human') st.mode = 'bot'; }
  else if (st.mode === 'human') st.mode = 'bot';

  // Pindah ke node (mengeksekusi node yang tidak menunggu, berhenti di node yang menunggu balasan)
  let dead = false; // IF / Switch tanpa jalur yang cocok
  const stay = () => { st.nodeId = cur ? cur.id : null; st.mode = cur && cur.node_type === 'ai' ? 'ai' : 'bot'; dead = true; };
  const enter = async (startId) => {
    let id = startId;
    const go = (n, type, val) => (cfg.edges.get(n.id) || []).find((x) => x.match_type === type && (val === undefined || x.match_value === val));
    for (let depth = 0; depth < MAX_DEPTH && out.filter((o) => o.type !== '_wait').length < MAX_OUT; depth++) {
      const n = cfg.nodes.get(id);
      if (!n) { st.nodeId = null; st.mode = 'bot'; return; }
      path.push(n.id);
      const edges = cfg.edges.get(n.id) || [];
      switch (n.node_type) {
        case 'message':
          out.push(payloadOf(n, v, io.buttons));
          st.miss = 0;
          { const nx = go(n, 'next'); if (nx) { id = nx.to_node_id; continue; } }
          if (!edges.length) { st.nodeId = null; st.mode = 'bot'; } else { st.nodeId = n.id; st.mode = 'bot'; }
          return;
        case 'ai':
          sayText(n.body);
          st.nodeId = n.id; st.mode = 'ai';
          return;
        case 'handoff':
          handoff('node', n.body);
          return;
        case 'ask':
          sayText(n.body);
          st.nodeId = n.id; st.mode = 'bot'; st.miss = 0;
          return;
        case 'end':
          sayText(n.body);
          st.nodeId = null; st.mode = 'bot'; st.miss = 0;
          return;
        case 'delay': case 'set': case 'label': case 'save': {
          if (n.node_type === 'delay') out.push({ type: '_wait', seconds: Number(n.delay_seconds) || 3 });
          else if (n.node_type === 'set') setVar(n.var_name, render(n.var_value, v));
          else if (n.node_type === 'label' && n.label_name) {
            const add = n.label_op !== 'remove';
            st.labels = st.labels.filter((l) => norm(l) !== norm(n.label_name));
            if (add) st.labels.push(n.label_name);
            input.labels = st.labels;
            events.push({ type: 'label', op: add ? 'add' : 'remove', name: n.label_name });
          } else if (n.node_type === 'save') {
            const want = String(n.var_value || '').split(/[,\s]+/).map(F.varName).filter(Boolean);
            const data = Object.entries(st.vars).filter(([k]) => !want.length || want.includes(k));
            if (want.length) data.sort((a, b) => want.indexOf(a[0]) - want.indexOf(b[0]));
            try {
              v.no_tiket = await io.saveEntry(n, data);
              events.push({ type: 'note', text: `Data tersimpan: ${n.form_name || n.name || 'Data'} (${v.no_tiket})` });
            } catch (e) { events.push({ type: 'note', text: 'Gagal menyimpan data: ' + String(e.message || e).slice(0, 120) }); }
          }
          const nx = go(n, 'any');
          if (!nx) { st.nodeId = null; st.mode = 'bot'; return; }
          id = nx.to_node_id;
          continue;
        }
        case 'hours': case 'lookup': {
          let ok;
          if (n.node_type === 'hours') ok = isOpen(n, io);
          else {
            const no = String(n.var_name ? st.vars[n.var_name] || '' : input.text || '').trim().toUpperCase().slice(0, 20);
            const hit = no ? await io.findEntry(no) : null;
            ok = !!hit;
            if (hit) { v.no_tiket = no; v.status_tiket = hit.status; v.catatan_tiket = hit.note || ''; }
          }
          const e = go(n, ok ? 'yes' : 'no');
          const lb = n.node_type === 'hours' ? (ok ? 'buka' : 'tutup') : (ok ? 'ditemukan' : 'tidak ditemukan');
          events.push({ type: 'note', text: `${n.name || 'Cek'}: ${lb}${e ? '' : ' (jalur belum tersambung)'}` });
          if (!e) { stay(); return; }
          id = e.to_node_id;
          continue;
        }
        case 'random': {
          const w = (n.conds || []).map((c) => Math.max(0, Number(c.value) || 0));
          let x = (io.rand ? io.rand() : Math.random()) * w.reduce((a, b) => a + b, 0);
          let k = 0; while (k < w.length - 1 && x >= w[k]) { x -= w[k]; k++; }
          const c = (n.conds || [])[k]; const e = c && go(n, 'case', c.id);
          events.push({ type: 'note', text: `${n.name || 'Acak'}: ${c ? c.label || k + 1 : '?'}${e ? '' : ' (jalur belum tersambung)'}` });
          if (!e) { stay(); return; }
          id = e.to_node_id;
          continue;
        }
        case 'webhook': {
          let res = null;
          try { res = await io.webhook(n, { vars: v, input, state: st }); } catch (e) { events.push({ type: 'note', text: 'Webhook gagal: ' + String(e.message || e).slice(0, 120) }); }
          if (res && typeof res.reply === 'string') sayText(res.reply);
          if (res && res.vars && typeof res.vars === 'object') Object.entries(res.vars).slice(0, 20).forEach(([k, x]) => { const key = F.varName(k); if (key && (typeof x !== 'object' || x === null)) setVar(key, x); });
          if (res && Array.isArray(res.replies)) res.replies.slice(0, 5).forEach((r) => sayText(String(r)));
          if (!edges.length) { st.nodeId = null; st.mode = 'bot'; return; }
          id = edges[0].to_node_id;
          continue;
        }
        case 'start':
          if (!edges.length) { st.nodeId = null; st.mode = 'bot'; return; }
          id = edges[0].to_node_id;
          continue;
        case 'if': {
          const ok = ifResult(n, input, io);
          const e = edges.find((x) => x.match_type === (ok ? 'yes' : 'no'));
          events.push({ type: 'note', text: `${n.name || 'IF'}: ${ok ? 'Ya' : 'Tidak'}${e ? '' : ' (jalur belum tersambung)'}` });
          if (!e) { stay(); return; }
          id = e.to_node_id;
          continue;
        }
        case 'switch': {
          const c = switchCase(n, input, io);
          const e = c ? edges.find((x) => x.match_type === 'case' && x.match_value === c.id) : edges.find((x) => x.match_type === 'else');
          events.push({ type: 'note', text: `${n.name || 'Switch'}: ${c ? 'kasus "' + (c.label || c.value || '?') + '"' : 'lainnya'}${e ? '' : ' (jalur belum tersambung)'}` });
          if (!e) { stay(); return; }
          id = e.to_node_id;
          continue;
        }
        default:
          st.nodeId = null; st.mode = 'bot';
          return;
      }
    }
    st.nodeId = null; st.mode = 'bot';
    events.push({ type: 'note', text: 'Alur berputar terlalu panjang dan dihentikan' });
  };

  const answerWithAi = async (aiNode, asNode) => {
    const r = await io.ai(input, v, aiNode);
    for (const t of r.notes || []) events.push({ type: 'note', text: 'AI: ' + t });
    if (r.error) {
      events.push({ type: 'note', text: 'AI gagal: ' + r.error });
      handoff('ai_error');
      return;
    }
    if (r.text) out.push({ type: 'text', text: r.text });
    if (r.handoff) { handoff('ai', null, !!r.text); return; }
    if (asNode) st.mode = 'ai';
  };

  // pelanggan diam terlalu lama -> jalur "tidak dibalas"
  if (input.timeout) {
    const e = cur && (cfg.edges.get(cur.id) || []).find((x) => x.match_type === 'timeout');
    if (e) await enter(e.to_node_id);
    return finish();
  }

  // 1) kata kunci global, 2) aturan node saat ini
  let edge = null;
  for (const g of cfg.globals) { edge = findEdge(cfg.edges.get(g.id), g, input, text); if (edge) break; }
  if (!edge && cur) edge = findEdge(cfg.edges.get(cur.id), cur, input, text);
  if (!edge && cur && cur.node_type === 'ask') {
    const ans = parseAnswer(cur.input_type, input);
    const find = (t) => (cfg.edges.get(cur.id) || []).find((x) => x.match_type === t);
    if (ans != null) {
      if (cur.var_name) setVar(cur.var_name, ans);
      const e = find('ok');
      if (e) await enter(e.to_node_id); else { st.nodeId = null; st.mode = 'bot'; }
      if (dead) sayText(bot.fallback_text || DEFAULT_FALLBACK);
      return finish();
    }
    st.miss += 1;
    if (cur.max_try > 0 && st.miss >= cur.max_try) {
      const e = find('fail');
      if (e) { await enter(e.to_node_id); return finish(); }
      handoff('miss');
      return finish();
    }
    sayText(cur.error_text || (EN() ? ERROR_EN : DEFAULT_ERROR)[cur.input_type] || (EN() ? ERROR_EN : DEFAULT_ERROR).text);
    return finish();
  }
  if (edge) {
    // simpan pilihan / balasan pelanggan bila diminta kotak pesan
    if (cur && cur.node_type === 'message' && cur.var_name && edge.from_node_id === cur.id) {
      const o = edge.match_type === 'option' ? (cur.options || []).find((x) => x.value === edge.match_value) : null;
      setVar(cur.var_name, o ? o.label : input.text);
    }
    st.miss = 0;
    await enter(edge.to_node_id);
    if (!dead) return finish();
    if (!cur) { sayText(bot.fallback_text || DEFAULT_FALLBACK); return finish(); }
    // IF / Switch tidak punya jalur yang cocok: perlakukan seperti "tidak ada aturan yang cocok" di tahap ini
  } else if (!cur) {
    // sesi baru -> mulai dari node Mulai
    if (cfg.start) await enter(cfg.start.id);
    if (dead) sayText(bot.fallback_text || DEFAULT_FALLBACK);
    return finish();
  }

  // tidak ada aturan yang cocok
  if (cur.node_type === 'ai') {
    await answerWithAi(cur, true);
    return finish();
  }
  st.miss += 1;
  if (bot.fallback_mode === 'ai' && io.aiReady && cfg.fallbackAi) {
    await answerWithAi(cfg.fallbackAi, false);
    return finish();
  }
  if (bot.miss_limit > 0 && st.miss >= bot.miss_limit) {
    handoff('miss');
    return finish();
  }
  sayText(bot.fallback_text || DEFAULT_FALLBACK);
  if (bot.fallback_mode === 'repeat' && cur.node_type === 'message') out.push(payloadOf(cur, v, io.buttons));
  return finish();
}

module.exports = { runStep, isOpen, parseAnswer, payloadOf, edgeMatches, condMatches, condIssue, ifResult, switchCase, safeRegex, norm, render, DEFAULT_FALLBACK, DEFAULT_HANDOFF };

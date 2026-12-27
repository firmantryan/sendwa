// Impor / ekspor alur bot sebagai JSON portabel (id berupa kunci yang mudah dibaca, bukan UUID).
// Format ini sengaja sederhana supaya bisa dibuat oleh AI lalu diimpor.
const { uuid, httpError } = require('../utils/helpers');
const botSvc = require('./bot');

const F = require('./botFields');

const FORMAT = 'sendwa-bot-flow';
const slug = (s) => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
const str = (v) => (v == null ? '' : String(v));

// ---------- ekspor ----------
async function exportFlow(bot) {
  const g = await botSvc.graphOf(bot);
  return toPortable(g, bot.name).flow;
}

// g = { nodes, edges } (bentuk graphOf / payload editor). Mengembalikan { flow, keyOf: Map(id -> kunci) }
function toPortable(g, botName) {
  const keyOf = new Map();
  const used = new Set();
  g.nodes.forEach((n, i) => {
    let k = n.type === 'start' ? 'start' : (slug(n.name) || n.type);
    if (used.has(k)) { let j = 2; while (used.has(`${k}_${j}`)) j++; k = `${k}_${j}`; }
    used.add(k); keyOf.set(n.id, k);
  });
  const condKey = new Map();
  const nodes = g.nodes.map((n) => {
    const o = { id: keyOf.get(n.id), type: n.type, name: n.name || '', x: Math.round(n.x), y: Math.round(n.y) };
    if (n.type === 'message') {
      o.msg_type = n.msg_type || 'text'; o.body = n.body || '';
      if (n.footer) o.footer = n.footer;
      if (n.media_url) o.media_url = n.media_url;
      if (o.msg_type === 'list' && n.list_button_text) o.list_button_text = n.list_button_text;
      if ((o.msg_type === 'buttons' || o.msg_type === 'list') && n.options.length) o.options = n.options.map((x) => ({ label: x.label, value: x.value, ...(x.description ? { description: x.description } : {}) }));
    } else if (n.type === 'ai') {
      o.body = n.body || ''; o.ai_instructions = n.ai_instructions || ''; o.ai_knowledge = n.ai_knowledge || '';
      o.ai_history = n.ai_history || 8; if (n.is_fallback) o.is_fallback = true;
      if (n.ai_source_id) o.ai_source_id = n.ai_source_id;
    } else if (n.type === 'handoff' || n.type === 'ask' || n.type === 'end' || n.type === 'note') {
      o.body = n.body || '';
    } else if (n.type === 'webhook') {
      o.webhook_url = n.webhook_url || '';
    } else if (n.type === 'if' || n.type === 'switch' || n.type === 'random') {
      if (n.type === 'if') o.cond_join = n.cond_join || 'and'; else if (n.type === 'switch') o.switch_field = n.switch_field || 'pesan';
      o.conds = (n.conds || []).map((c, i) => {
        const ck = `c${i + 1}`; condKey.set(c.id, `${keyOf.get(n.id)}:${ck}`);
        return n.type === 'if' ? { field: c.field, operator: c.operator, value: c.value } : { id: ck, label: c.label, ...(n.type === 'switch' ? { operator: c.operator } : {}), value: c.value };
      });
    }
    if (n.type === 'hours') { o.hours = n.hours || []; if ((n.holidays || []).length) o.holidays = n.holidays; }
    for (const k of F.EXTRA_COLS) if (F.EXTRA[k].on.includes(n.type)) { const v = F.EXTRA[k].clean(n[k]); if (v !== F.EXTRA[k].def) o[k] = v; }
    return o;
  });
  const edges = g.edges.map((e) => {
    const o = { from: keyOf.get(e.from), to: keyOf.get(e.to), match_type: e.match_type };
    if (e.match_type === 'case') o.match_value = (condKey.get(e.match_value) || '').split(':')[1] || '';
    else if (e.match_value) o.match_value = e.match_value;
    return o;
  }).filter((e) => e.from && e.to);
  return { flow: { format: FORMAT, version: 1, name: botName || '', nodes, edges }, keyOf };
}

// ---------- impor ----------
function parseInput(input) {
  if (input && typeof input === 'object') return input;
  let s = str(input).trim();
  if (!s) throw httpError(422, 'JSON kosong');
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw httpError(422, 'Isi bukan JSON yang valid');
  try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { throw httpError(422, 'JSON tidak valid: ' + String(e.message).slice(0, 120)); }
}

function autoLayout(nodes, edges) {
  const byKey = new Map(nodes.map((n) => [n.id, n]));
  const depth = new Map();
  const start = nodes.find((n) => n.type === 'start');
  const queue = start ? [start.id] : [];
  if (start) depth.set(start.id, 0);
  while (queue.length) {
    const k = queue.shift();
    for (const e of edges) if (e.from === k && byKey.has(e.to) && !depth.has(e.to)) { depth.set(e.to, depth.get(k) + 1); queue.push(e.to); }
  }
  const globals = nodes.filter((n) => n.type === 'global');
  const cols = new Map();
  nodes.forEach((n) => {
    let d = depth.has(n.id) ? depth.get(n.id) : (n.type === 'global' ? 0 : 1);
    if (n.type === 'global') d = 0;
    if (!cols.has(d)) cols.set(d, []);
    cols.get(d).push(n);
  });
  for (const [d, list] of cols) list.forEach((n, i) => { n.x = 40 + d * 330; n.y = 40 + i * 230 + (n.type === 'global' && d === 0 ? 0 : 0); });
  if (globals.length && start) globals.forEach((g, i) => { g.y = 330 + i * 200; });
}

async function importFlow(bot, input, lang = 'id') {
  const { gNodes, gEdges, notes } = portableToGraph(input, lang);
  const out = await botSvc.saveGraph(bot, { nodes: gNodes, edges: gEdges });
  return { issues: out.issues, notes, nodes: gNodes.length, edges: gEdges.length };
}

// Ubah JSON portabel menjadi graf (id UUID). keepIds: Map(kunci -> UUID lama) agar kotak yang tidak berubah tetap punya id yang sama.
function portableToGraph(input, lang = 'id', keepIds) {
  const en = lang === 'en';
  const src = parseInput(input);
  const rawNodes = Array.isArray(src.nodes) ? src.nodes : null;
  if (!rawNodes || !rawNodes.length) throw httpError(422, 'JSON harus punya daftar "nodes"');
  const rawEdges = Array.isArray(src.edges) ? src.edges : [];
  const keys = new Set();
  const nodes = rawNodes.map((n, i) => {
    const o = { ...n, id: str(n && n.id).trim() || `node_${i + 1}`, type: str(n && n.type).trim().toLowerCase() };
    if (keys.has(o.id)) throw httpError(422, `ID node ganda: "${o.id}"`);
    keys.add(o.id);
    return o;
  });
  const types = F.NODE_TYPES;
  for (const n of nodes) if (!types.includes(n.type)) throw httpError(422, `Tipe node "${n.type}" (id ${n.id}) tidak dikenal. Tipe yang valid: ${types.join(', ')}`);
  if (nodes.filter((n) => n.type === 'start').length > 1) throw httpError(422, 'Hanya boleh ada satu node bertipe start');
  const edges = rawEdges.map((e) => ({ ...e, from: str(e && e.from).trim(), to: str(e && e.to).trim() }));
  const notes = [];

  // node Mulai otomatis bila tidak ada
  let start = nodes.find((n) => n.type === 'start');
  if (!start) {
    start = { id: 'start', type: 'start', name: 'Mulai' };
    while (keys.has(start.id)) start.id += '_';
    keys.add(start.id); nodes.unshift(start);
    notes.push(en ? 'A Start node was added automatically' : 'Node Mulai ditambahkan otomatis');
  }
  if (!edges.some((e) => e.from === start.id)) {
    const first = nodes.find((n) => !F.noIn(n) && n.type !== 'handoff' && n.type !== 'end');
    if (first) { edges.push({ from: start.id, to: first.id, match_type: 'any' }); notes.push(en ? `Start was connected to "${first.name || first.id}"` : `Mulai disambungkan ke "${first.name || first.id}"`); }
  }
  if (!nodes.some((n) => n.x != null && n.y != null && (Number(n.x) || Number(n.y)))) autoLayout(nodes, edges);

  // id baru (UUID) untuk semua node & kondisi
  const idOf = new Map(nodes.map((n) => [n.id, (keepIds && keepIds.get(n.id)) || uuid()]));
  const condIds = new Map(); // `${nodeKey}|${kunci kondisi}` -> uuid
  const gNodes = nodes.map((n) => {
    const out = {
      id: idOf.get(n.id), type: n.type, name: n.name, x: n.x, y: n.y, msg_type: n.msg_type, body: n.body, footer: n.footer, media_url: n.media_url,
      list_button_text: n.list_button_text, webhook_url: n.webhook_url, ai_instructions: n.ai_instructions, ai_knowledge: n.ai_knowledge,
      ai_history: n.ai_history, is_fallback: n.is_fallback, ai_source_id: n.ai_source_id, cond_join: n.cond_join, switch_field: n.switch_field,
      options: Array.isArray(n.options) ? n.options.map((o) => (typeof o === 'string' ? { label: o } : o)) : [],
      conds: [], hours: n.hours, holidays: n.holidays, ...Object.fromEntries(F.EXTRA_COLS.map((k) => [k, n[k]])),
    };
    if (Array.isArray(n.conds)) {
      out.conds = n.conds.map((c, i) => {
        const cid = uuid();
        condIds.set(`${n.id}|${str(c && c.id) || `c${i + 1}`}`, cid);
        if (c && c.label) condIds.set(`${n.id}|label:${str(c.label).trim().toLowerCase()}`, cid);
        condIds.set(`${n.id}|#${i + 1}`, cid);
        return { id: cid, field: c && c.field, operator: c && c.operator, value: c && c.value, label: c && c.label };
      });
    }
    return out;
  });
  const nodeByKey = new Map(nodes.map((n) => [n.id, n]));
  let dropped = 0;
  const gEdges = [];
  for (const e of edges) {
    const from = nodeByKey.get(e.from); const to = nodeByKey.get(e.to);
    if (!from || !to) { dropped++; continue; }
    let mt = str(e.match_type).trim().toLowerCase() || 'any';
    let mv = e.match_value == null ? '' : str(e.match_value);
    if ((from.type === 'switch' || from.type === 'random') && mt === 'case') {
      mv = condIds.get(`${from.id}|${mv}`) || condIds.get(`${from.id}|label:${mv.trim().toLowerCase()}`) || condIds.get(`${from.id}|#${mv}`) || '';
    } else if (mt === 'option' && Array.isArray(from.options)) {
      const opts = from.options.map((o) => (typeof o === 'string' ? { label: o } : o));
      if (!opts.some((o) => str(o.value) === mv)) {
        if (/^\d{1,2}$/.test(mv.trim()) && opts[Number(mv) - 1]) mv = str(opts[Number(mv) - 1].value) || mv;
        else {
        const hit = opts.find((o) => str(o.label).trim().toLowerCase() === mv.trim().toLowerCase());
        if (hit) mv = str(hit.value) || mv;
        }
      }
    }
    gEdges.push({ from: idOf.get(e.from), to: idOf.get(e.to), match_type: mt, match_value: mv });
  }
  if (dropped) notes.push(en ? `${dropped} connection(s) dropped because they point to nodes that do not exist` : `${dropped} garis dibuang karena merujuk node yang tidak ada`);
  for (const n of nodes) {
    if (n.type !== 'webhook' || !n.webhook_url) continue;
    let host = ''; try { host = new URL(String(n.webhook_url)).host; } catch (_) { host = String(n.webhook_url).slice(0, 60); }
    notes.push(en ? `Webhook "${n.name || n.id}" sends customer messages to ${host}. Make sure you trust it` : `Webhook "${n.name || n.id}" mengirim pesan pelanggan ke ${host}. Pastikan Anda memercayainya`);
  }
  return { gNodes, gEdges, notes };
}

// ---------- prompt untuk AI ----------
const AI_PROMPT = `You are a WhatsApp chatbot flow designer for the SendWA bot builder. Produce ONE JSON object that the user can import. Output only JSON (no explanation).

Write all customer-facing texts in the language the user asks for (default: Indonesian, friendly tone). Use {{nama}} for the customer's name, {{bot}} for the bot name, {{nomor}} for the phone number, {{pesan}} for the last message, {{sapaan}} for pagi/siang/sore/malam, {{tanggal}}, {{jam}}, {{hari}}, and {{your_var}} for data stored by ask/set nodes.

JSON shape:
{
  "format": "sendwa-bot-flow",
  "version": 1,
  "nodes": [ ... ],
  "edges": [ ... ]
}

NODES (every node has a unique "id" you invent, a "type" and a "name"):
- {"id":"start","type":"start","name":"Mulai"}  Exactly one. Connect it to the first message.
- {"id":"menu","type":"message","name":"Menu utama","msg_type":"text|image|video|document|audio|buttons|list","body":"...","footer":"(optional)","media_url":"(public https URL, for image/video/document/audio)","list_button_text":"(list only, max 20 chars)","options":[{"label":"Harga","value":"harga","description":"(list only)"}]}
    buttons: max 3 options, label max 20 chars. list: max 10 options, label max 24 chars. Plain text works too: when the customer replies with the option NUMBER (1, 2, ...) or its label, that option is chosen.
    A message node WAITS for the customer's next reply and then follows one of its outgoing edges. A message with no outgoing edge ends the conversation step.
    Extra message edges: "next" = continue to the next node immediately without waiting for a reply; "timeout" = the customer did not reply within the node's "timeout_minutes" (1-1440). Optional "var_name" stores the customer's reply or chosen option.
- {"id":"x","type":"ai","name":"Tanya asisten","body":"(greeting)","ai_instructions":"(rules)","ai_knowledge":"(facts the AI may use)","ai_history":8,"is_fallback":false}  AI keeps answering until a global keyword or a rule sends the customer elsewhere. At most one ai node may have is_fallback true (answers when nothing else matches).
- {"id":"cs","type":"handoff","name":"Hubungi CS","body":"(text sent before handing over to a human)"}  No outgoing edges.
- {"id":"w","type":"webhook","name":"Kirim ke sistem","webhook_url":"https://..."}  Calls a URL; the response may contain {"reply":"text","vars":{"nama_data":"value"}}; vars are stored as customer data. One outgoing edge (match_type any).
- {"id":"g","type":"global","name":"Kata kunci global"}  Rules that work from ANY point of the conversation (e.g. the customer types "menu"). Only equals / contains / starts_with / regex edges.
- {"id":"i","type":"if","name":"Jam buka?","cond_join":"and|or","conds":[{"field":"jam","operator":"between","value":"08:00-17:00"}]}  Edges: match_type "yes" and "no" (one each).
- {"id":"s","type":"switch","name":"Cabang","switch_field":"pesan","conds":[{"id":"c1","label":"Jakarta","operator":"contains","value":"jakarta"}]}  Edges: match_type "case" with match_value = the condition id (c1), and optionally one "else".
- {"id":"q","type":"ask","name":"Tanya alamat","body":"Alamat lengkapnya di mana?","input_type":"text|number|phone|email|date|media","var_name":"alamat","error_text":"(optional, sent when the answer is invalid)","max_try":3,"timeout_minutes":0}  Asks ONE question, waits, validates the answer and stores it in the customer's data as {{alamat}}. Edges: "ok" (valid answer), "fail" (too many invalid answers, optional: without it the chat goes to a human), "timeout" (optional, needs timeout_minutes > 0). Use one ask node per piece of data.
- {"id":"h","type":"hours","name":"Jam operasional","hours":[{"day":1,"open":"08:00","close":"17:00"}],"holidays":["2026-12-25"]}  day: 0 = Sunday ... 6 = Saturday. Edges: "yes" (open) and "no" (closed).
- {"id":"d","type":"delay","delay_seconds":3}  Waits 1-60 seconds before the next message. One edge "any".
- {"id":"v","type":"set","var_name":"paket","var_value":"Pro"}  Stores a value in the customer's data (var_value may contain {{variables}}). One edge "any".
- {"id":"l","type":"label","label_op":"add|remove","label_name":"Calon pembeli"}  Labels the contact, usable for broadcasts. One edge "any".
- {"id":"sv","type":"save","form_name":"Pesanan","var_value":"alamat, jumlah"}  Saves the listed customer data (empty var_value = all data) as a new entry with a ticket number, then {{no_tiket}} is available in the next messages. One edge "any".
- {"id":"lk","type":"lookup","var_name":"tiket"}  Looks up the ticket number stored in {{tiket}}. Edges: "yes" (found; {{status_tiket}} and {{catatan_tiket}} are available) and "no".
- {"id":"r","type":"random","conds":[{"id":"c1","label":"A","value":"50"},{"id":"c2","label":"B","value":"50"}]}  Random split, value = weight 0-100, 2 to 5 paths. Edges: "case" with match_value = condition id.
- {"id":"e","type":"end","body":"(optional closing text)"}  Ends the conversation; the next message starts from the beginning. No outgoing edges.
- {"id":"n","type":"note","body":"(note for the team, never sent)","color":"yellow|green|blue|pink|gray"}  A sticky note. No edges at all.
  Condition fields for if/switch: pesan, nama, nomor, tipe, jam, hari, label (value = label name, operators equals / not_equals), and var:<name> for stored customer data (e.g. var:kota). Operators: equals, not_equals, contains, not_contains, starts_with, ends_with, regex, empty, not_empty, between, not_between, gt, lt. Day names are Indonesian (senin|selasa|rabu|kamis|jumat|sabtu|minggu).

EDGES: {"from":"nodeId","to":"nodeId","match_type":"...","match_value":"..."}
- from a message node with options: match_type "option", match_value = the option's "value".
- from a message node without options, or from start/ai/webhook: match_type "any".
- from a message node, you may also use equals / contains / starts_with / regex with match_value (separate alternatives with | ), e.g. {"match_type":"contains","match_value":"harga|biaya"}.
- from global: equals / contains / starts_with / regex.
- from if / hours / lookup: yes / no. From switch: case / else. From random: case. From ask: ok / fail / timeout. From delay / set / label / save: any. Handoff, end and note have no outgoing edges.
- No edge may point to a start, global or note node.

DESIGN RULES:
1. Give every menu a way back (a global "menu" keyword is the simplest).
2. Every option must have an edge. Keep texts short and warm, use WhatsApp formatting (*bold*).
3. Collect nothing sensitive. Never invent prices, phone numbers or addresses: use clearly marked placeholders like [HARGA] if the user did not provide them.
4. Limits: max 200 nodes, 600 edges.

Now design the flow the user describes next.`;

module.exports = { exportFlow, importFlow, autoLayout, toPortable, portableToGraph, parseInput, AI_PROMPT, FORMAT };

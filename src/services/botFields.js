// Daftar tipe kotak dan kolom tambahannya: satu sumber untuk penyimpanan, editor, impor/ekspor, dan Chat AI.
const NODE_TYPES = ['start', 'message', 'ask', 'ai', 'handoff', 'webhook', 'global', 'if', 'switch', 'hours', 'delay', 'set', 'label', 'random', 'save', 'lookup', 'end', 'note'];
const MSG_TYPES = ['text', 'image', 'video', 'document', 'audio', 'buttons', 'list'];
const MEDIA_TYPES = ['image', 'video', 'document', 'audio'];
const MATCH_TYPES = ['any', 'option', 'equals', 'contains', 'starts_with', 'regex', 'yes', 'no', 'case', 'else', 'ok', 'fail', 'next', 'timeout'];
const INPUT_TYPES = ['text', 'number', 'phone', 'email', 'date', 'media'];
const COLORS = ['yellow', 'green', 'blue', 'pink', 'gray'];

const VAR_RE = /^[a-z][a-z0-9_]{0,39}$/;
// Nama yang diisi sistem, tidak bisa dipakai untuk data pelanggan
const SYSTEM_VARS = ['nama', 'nomor', 'bot', 'pesan', 'jam', 'tanggal', 'hari', 'sapaan', 'no_tiket', 'status_tiket', 'catatan_tiket'];
const varName = (s) => {
  const v = String(s == null ? '' : s).toLowerCase().trim().replace(/[{}]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 40);
  return VAR_RE.test(v) && !SYSTEM_VARS.includes(v) ? v : '';
};
const cut = (v, n) => (v == null ? '' : String(v)).slice(0, n);
const int = (lo, hi, d) => (v) => { const n = Math.round(Number(v)); return v === '' || v == null || !Number.isFinite(n) ? d : Math.min(hi, Math.max(lo, n)); };
const pick = (list, d) => (v) => (list.includes(v) ? v : d);
const text = (n) => (v) => cut(v, n).trim();

// kolom bot_nodes yang ditambahkan di v1.1.0: { bawaan, tipe pemakai, pembersih }
const EXTRA = {
  media_filename: { def: '', on: ['message'], clean: text(255) },
  input_type: { def: 'text', on: ['ask'], clean: pick(INPUT_TYPES, 'text') },
  var_name: { def: '', on: ['message', 'ask', 'set', 'lookup'], clean: varName },
  var_value: { def: '', on: ['set', 'save'], clean: text(1000) },
  error_text: { def: '', on: ['ask'], clean: text(500) },
  max_try: { def: 3, on: ['ask'], clean: int(0, 10, 3) },
  timeout_minutes: { def: 0, on: ['message', 'ask'], clean: int(0, 1440, 0) },
  delay_seconds: { def: 3, on: ['delay'], clean: int(1, 60, 3) },
  label_name: { def: '', on: ['label'], clean: text(40) },
  label_op: { def: 'add', on: ['label'], clean: pick(['add', 'remove'], 'add') },
  form_name: { def: '', on: ['save'], clean: text(60) },
  color: { def: 'yellow', on: ['note'], clean: pick(COLORS, 'yellow') },
};
const EXTRA_COLS = Object.keys(EXTRA);

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
// Jadwal buka: [{ day: 0 (Minggu) - 6, open: '08:00', close: '17:00' }], boleh lebih dari satu rentang per hari
function cleanHours(list) {
  const out = [];
  for (const h of (Array.isArray(list) ? list : []).slice(0, 21)) {
    const day = Number(h && h.day);
    const open = String((h && h.open) || ''); const close = String((h && h.close) || '');
    if (Number.isInteger(day) && day >= 0 && day <= 6 && HM.test(open) && HM.test(close) && open !== close) out.push({ day, open, close });
  }
  return out.sort((a, b) => a.day - b.day || a.open.localeCompare(b.open));
}
const cleanHolidays = (list) => [...new Set((Array.isArray(list) ? list : []).map(String).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d))))].sort().slice(0, 60);

// Jalur bernama yang dimiliki tiap tipe kotak (di luar aturan pesan biasa)
function branchKeys(n) {
  const t = n.node_type || n.type;
  if (t === 'if' || t === 'hours' || t === 'lookup') return ['yes', 'no'];
  const k = [];
  if (t === 'ask') k.push('ok', 'fail');
  if ((t === 'ask' || t === 'message') && Number(n.timeout_minutes) > 0) k.push('timeout');
  return k;
}
// Hanya punya jalur bernama, tanpa aturan pesan biasa
const isBranch = (n) => ['if', 'hours', 'lookup', 'ask', 'switch', 'random'].includes(n.node_type || n.type);
const noOut = (n) => ['handoff', 'end', 'note'].includes(n.node_type || n.type);
const noIn = (n) => ['start', 'global', 'note'].includes(n.node_type || n.type);

module.exports = { NODE_TYPES, MSG_TYPES, MEDIA_TYPES, MATCH_TYPES, INPUT_TYPES, COLORS, SYSTEM_VARS, VAR_RE, varName, EXTRA, EXTRA_COLS, cleanHours, cleanHolidays, branchKeys, isBranch, noOut, noIn };

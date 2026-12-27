// AI bersama: dipakai Chat AI dan bot yang tidak punya model sendiri.
// Provider = penyedia + API key (diisi sekali). Model = banyak per provider, diurutkan; bila satu gagal, lanjut ke berikutnya.
const { q, one } = require('../db');
const ai = require('./ai');

const KINDS = {
  openai: { label: 'OpenAI', model: 'gpt-4o-mini', models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'], doc: 'https://platform.openai.com/api-keys' },
  gemini: { label: 'Google Gemini', model: 'gemini-2.0-flash', models: ['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-2.5-pro'], doc: 'https://aistudio.google.com/apikey' },
  claude: { label: 'Anthropic Claude', model: 'claude-haiku-5-5', models: ['claude-haiku-5-5', 'claude-sonnet-5-5'], doc: 'https://console.anthropic.com/settings/keys' },
  dattio: { label: 'Dattio AI', model: 'glm-5.2', models: ['glm-5.2', 'glm-5.3', 'deepseek-v4-flash', 'deepseek-v4-pro', 'kimi-k2.8'], doc: 'https://dattioai.com/docs' },
  compat: { label: 'Lainnya (kompatibel OpenAI)', model: '', models: [], doc: '' },
};
const crypto = require('crypto');
const COOLDOWN_MS = 120000;

// Jenis error dari pesan mentah penyedia. expired/quota/auth = masalah langganan/key.
function classify(msg) {
  const m = String(msg || '');
  if (/expired|subscription|exp ?date|langganan/i.test(m)) return 'expired';
  if (/quota|insufficient|balance|billing|payment|credit|limit (exceeded|reached)|exhausted/i.test(m)) return 'quota';
  if (/\b40[13]\b|unauthori|forbidden|invalid.{0,12}api key|incorrect api key|api key (not|is)|api key tidak/i.test(m)) return 'auth';
  if (/\b429\b|rate.?limit|too many/i.test(m)) return 'rate';
  if (/timeout|timed out|abort|tidak merespons/i.test(m)) return 'timeout';
  if (/econn|enotfound|fetch failed|tidak dapat terhubung|socket/i.test(m)) return 'network';
  if (/json|kosong|bukan|terpotong/i.test(m)) return 'invalid';
  return 'other';
}
const OWNER_KINDS = new Set(['expired', 'quota', 'auth']);
const userMessageFor = (types) => (types.some((t) => OWNER_KINDS.has(t))
  ? 'Layanan AI menolak permintaan karena langganan, kuota, atau API key bermasalah. Periksa penyebabnya di menu Log AI.'
  : 'Layanan AI sedang sibuk atau bermasalah. Coba lagi beberapa saat lagi; detailnya ada di menu Log AI.');

// Catat tiap pemanggilan AI (berhasil/gagal) untuk halaman Log AI. Best-effort: tidak pernah menggagalkan permintaan.
function logEvent(e) {
  q('INSERT INTO ai_logs (id, user_id, bot_id, source, provider_name, kind, model, status, error_type, message, ms) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [crypto.randomUUID(), e.userId || null, e.botId || null, e.source || 'chat_ai', e.provider || null, e.kind || null, e.model || null, e.ok ? 'ok' : 'error', e.ok ? null : (e.type || 'other'), e.ok ? null : String(e.message || '').replace(/\s+/g, ' ').slice(0, 480), e.ms == null ? null : Math.round(e.ms)]).catch(() => {});
  if (Math.random() < 0.02) q('DELETE FROM ai_logs WHERE created_at < DATE_SUB(NOW(), INTERVAL 30 DAY)').catch(() => {});
}
const coolUntil = new Map();

// Rantai model aktif berurutan: model aktif + provider aktif + key terisi
async function chain() {
  const rows = await q(`SELECT m.id, m.model, m.label, m.sort_order, p.id AS provider_id, p.kind, p.name AS provider_name, p.base_url, p.api_key_enc
    FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id
    WHERE m.is_enabled=1 AND p.is_active=1 ORDER BY m.sort_order, m.created_at, m.id`);
  return rows.map((r) => ({ ...r, key: ai.decryptKey(r.api_key_enc) })).filter((r) => r.key);
}
async function ready() { return (await chain()).length > 0; }

function record(m, ok, err, ms) {
  if (!m.id) return;
  if (ok) coolUntil.delete(m.id); else coolUntil.set(m.id, Date.now() + COOLDOWN_MS);
  q('UPDATE ai_models SET last_status=?, last_error=?, last_ms=?, last_used_at=NOW() WHERE id=?', [ok ? 'ok' : 'error', ok ? null : String(err).slice(0, 250), ms == null ? null : Math.round(ms), m.id]).catch(() => {});
}

// Jalankan permintaan ke model berurutan. Hasil: teks jawaban. Melempar Error bila semua gagal.
async function run({ system, turns, maxTokens = 600, timeoutMs = 60000, ctx = {} }) {
  const list = await chain();
  if (!list.length) throw new Error('Belum ada model AI aktif (menu AI Provider dan Konfigurasi AI)');
  const now = Date.now();
  const order = [...list.filter((m) => !(coolUntil.get(m.id) > now)), ...list.filter((m) => coolUntil.get(m.id) > now)];
  const deadline = now + timeoutMs * 1.5;
  const fails = []; const types = [];
  for (const m of order) {
    const left = deadline - Date.now();
    if (fails.length && left < 5000) break;
    const t0 = Date.now();
    try {
      const text = await ai.callProvider({ provider: m.kind, model: m.model || undefined, key: m.key, base: m.base_url, system, turns, maxTokens, timeoutMs: Math.max(5000, Math.min(timeoutMs, left)) });
      if (!text) throw new Error('jawaban kosong');
      record(m, true, null, Date.now() - t0);
      logEvent({ ...ctx, provider: m.provider_name, kind: m.kind, model: m.model, ok: true, ms: Date.now() - t0 });
      ctx.used = { provider: m.provider_name, kind: m.kind, model: m.model };
      return text;
    } catch (e) {
      const msg = String(e.message || e).slice(0, 120);
      record(m, false, msg, Date.now() - t0);
      logEvent({ ...ctx, provider: m.provider_name, kind: m.kind, model: m.model, ok: false, type: classify(e.message), message: e.message, ms: Date.now() - t0 });
      types.push(classify(e.message));
      fails.push((m.label || m.model || m.kind) + ': ' + msg);
    }
  }
  const err = new Error(fails.length > 1 ? 'Semua model gagal (' + fails.join('; ').slice(0, 220) + ')' : fails[0]);
  err.userMessage = userMessageFor(types);
  throw err;
}

// Uji satu model (tombol Tes)
async function testModel(id) {
  const m = await one(`SELECT m.id, m.model, p.kind, p.name AS provider_name, p.base_url, p.api_key_enc FROM ai_models m JOIN ai_providers p ON p.id=m.provider_id WHERE m.id=?`, [id]);
  if (!m) return null;
  const t0 = Date.now();
  try {
    const t = await ai.test({ provider: m.kind, model: m.model, key: ai.decryptKey(m.api_key_enc), base: m.base_url });
    const ms = Date.now() - t0;
    record(m, true, null, ms);
    logEvent({ source: 'test', provider: m.provider_name, kind: m.kind, model: m.model, ok: true, ms });
    return { ok: true, reply: String(t).slice(0, 80), ms };
  } catch (e) { const ms = Date.now() - t0; record(m, false, e.message, ms); logEvent({ source: 'test', provider: m.provider_name, kind: m.kind, model: m.model, ok: false, type: classify(e.message), message: e.message, ms }); return { ok: false, error: String(e.message || e).slice(0, 180), ms }; }
}

module.exports = { classify, logEvent, KINDS, chain, ready, run, testModel };

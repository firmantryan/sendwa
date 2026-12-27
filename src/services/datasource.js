// Sumber data untuk AI: Google Sheets (OAuth, akses file yang dipilih lewat Picker) atau link Google Sheets/CSV.
// Data dibaca saat pelanggan bertanya (di-cache singkat), lalu baris yang relevan disisipkan ke prompt AI.
const crypto = require('crypto');
const cfg = require('../config');
const { q, one } = require('../db');
const { uuid, httpError } = require('../utils/helpers');
const totp = require('./totp');

const SCOPE = 'openid email https://www.googleapis.com/auth/drive.file';
const MAX_ROWS = 3000;
const MAX_COLS = 30;
const MAX_CELL = 300;
const PROMPT_CHARS = 6000;
const FETCH_TIMEOUT = 15000;

const enabled = () => !!(cfg.GOOGLE_CLIENT_ID && cfg.GOOGLE_CLIENT_SECRET);
const pickerReady = () => enabled() && !!(cfg.GOOGLE_API_KEY && cfg.GOOGLE_PROJECT_NUMBER);
const redirectUri = () => cfg.APP_URL + '/oauth/google/callback';

async function gfetch(url, opt = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), FETCH_TIMEOUT);
  try {
    return await fetch(url, { ...opt, signal: ctl.signal });
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Google tidak merespons (timeout)');
    throw new Error('Tidak dapat terhubung ke Google');
  } finally { clearTimeout(t); }
}

// ---------- OAuth ----------
function authUrl(state) {
  const p = new URLSearchParams({
    client_id: cfg.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(), response_type: 'code', scope: SCOPE,
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state,
  });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + p.toString();
}

async function tokenRequest(params) {
  const res = await gfetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.GOOGLE_CLIENT_ID, client_secret: cfg.GOOGLE_CLIENT_SECRET, ...params }).toString(),
  });
  let d = null;
  try { d = await res.json(); } catch { /* bukan JSON */ }
  if (!res.ok) {
    const e = new Error(d && (d.error_description || d.error) ? String(d.error_description || d.error) : 'HTTP ' + res.status);
    e.code = d && d.error;
    throw e;
  }
  return d;
}

const emailOf = (idToken) => {
  try { return String(JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8')).email || '').slice(0, 190) || null; } catch { return null; }
};

// Tukar kode otorisasi -> simpan refresh token terenkripsi (satu koneksi per pengguna)
async function connect(userId, code) {
  const d = await tokenRequest({ code, grant_type: 'authorization_code', redirect_uri: redirectUri() });
  const scope = String(d.scope || '');
  if (!scope.includes('drive.file')) throw httpError(400, 'Izin akses file Google tidak diberikan. Ulangi dan centang izin yang diminta.');
  const old = await one('SELECT id, refresh_token_enc FROM google_connections WHERE user_id=?', [userId]);
  const refresh = d.refresh_token ? totp.encrypt(d.refresh_token) : (old && old.refresh_token_enc);
  if (!refresh) throw httpError(400, 'Google tidak mengirim izin jangka panjang. Cabut akses SendWA di akun Google Anda lalu coba lagi.');
  const email = emailOf(d.id_token);
  if (old) {
    await q('UPDATE google_connections SET refresh_token_enc=?, google_email=?, scope=? WHERE id=?', [refresh, email, scope.slice(0, 400), old.id]);
    accessCache.delete(old.id);
    return old.id;
  }
  const id = uuid();
  await q('INSERT INTO google_connections (id, user_id, google_email, refresh_token_enc, scope) VALUES (?,?,?,?,?)', [id, userId, email, refresh, scope.slice(0, 400)]);
  return id;
}

const accessCache = new Map(); // connectionId -> { token, exp }
async function accessToken(conn) {
  const hit = accessCache.get(conn.id);
  if (hit && hit.exp > Date.now() + 60000) return hit.token;
  let refresh;
  try { refresh = totp.decrypt(conn.refresh_token_enc); } catch { throw new Error('Koneksi Google rusak. Hubungkan ulang.'); }
  try {
    const d = await tokenRequest({ refresh_token: refresh, grant_type: 'refresh_token' });
    accessCache.set(conn.id, { token: d.access_token, exp: Date.now() + (Number(d.expires_in) || 3000) * 1000 });
    return d.access_token;
  } catch (e) {
    if (e.code === 'invalid_grant') throw new Error('Izin Google dicabut atau kedaluwarsa. Hubungkan ulang akun Google.');
    throw e;
  }
}

const connectionOf = (userId) => one('SELECT id, google_email, refresh_token_enc, created_at FROM google_connections WHERE user_id=?', [userId]);

async function disconnect(userId) {
  const c = await connectionOf(userId);
  if (!c) return;
  try {
    const rt = totp.decrypt(c.refresh_token_enc);
    await gfetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'token=' + encodeURIComponent(rt) });
  } catch { /* pencabutan di sisi Google hanya upaya terbaik */ }
  accessCache.delete(c.id);
  await q('DELETE FROM google_connections WHERE id=?', [c.id]); // data_sources terkait ikut terhapus (cascade)
  cache.clear();
}

// ---------- Google Sheets API ----------
const SHEET_ID = /^[A-Za-z0-9_-]{20,120}$/;

async function sheetsApi(token, path) {
  const res = await gfetch('https://sheets.googleapis.com/v4/spreadsheets/' + path, { headers: { Authorization: 'Bearer ' + token } });
  let d = null;
  try { d = await res.json(); } catch { /* bukan JSON */ }
  if (!res.ok) {
    const st = d && d.error && d.error.status;
    if (res.status === 404 || res.status === 403) throw new Error('SendWA tidak punya akses ke file ini. Pilih ulang file lewat tombol Pilih Spreadsheet.');
    if (res.status === 429) throw new Error('Batas pemakaian Google tercapai, coba lagi sebentar lagi.');
    throw new Error((d && d.error && d.error.message ? String(d.error.message) : st || 'HTTP ' + res.status).slice(0, 200));
  }
  return d;
}

async function listTabs(userId, spreadsheetId) {
  if (!SHEET_ID.test(String(spreadsheetId))) throw httpError(422, 'ID spreadsheet tidak valid');
  const conn = await connectionOf(userId);
  if (!conn) throw httpError(400, 'Akun Google belum terhubung');
  const d = await sheetsApi(await accessToken(conn), `${spreadsheetId}?fields=properties.title,sheets.properties(title,sheetId)`);
  return { title: (d.properties && d.properties.title) || '', tabs: (d.sheets || []).map((s) => s.properties.title) };
}

// ---------- CSV ----------
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let inQ = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else inQ = false; } else cell += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
      if (rows.length > MAX_ROWS + 1) break;
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// Terima link Google Sheets biasa, link "Publikasikan ke web", atau link ekspor CSV. Hanya host docs.google.com (cegah SSRF).
function csvUrlFrom(input) {
  let u;
  try { u = new URL(String(input).trim()); } catch { throw httpError(422, 'Link tidak valid'); }
  if (u.protocol !== 'https:' || u.hostname !== 'docs.google.com' || u.port) throw httpError(422, 'Hanya link Google Sheets (docs.google.com) yang didukung');
  const pub = u.pathname.match(/^\/spreadsheets\/d\/e\/([A-Za-z0-9_-]+)\/pub/);
  if (pub) {
    const gid = u.searchParams.get('gid');
    return `https://docs.google.com/spreadsheets/d/e/${pub[1]}/pub?output=csv${gid && /^\d+$/.test(gid) ? '&gid=' + gid : ''}`;
  }
  const m = u.pathname.match(/^\/spreadsheets\/d\/([A-Za-z0-9_-]{20,120})/);
  if (!m) throw httpError(422, 'Link Google Sheets tidak dikenali. Salin link dari bilah alamat saat spreadsheet terbuka.');
  const gidRaw = u.searchParams.get('gid') || (u.hash.match(/gid=(\d+)/) || [])[1] || '0';
  const gid = /^\d+$/.test(gidRaw) ? gidRaw : '0';
  return `https://docs.google.com/spreadsheets/d/${m[1]}/export?format=csv&gid=${gid}`;
}

// ---------- baca tabel ----------
const cache = new Map(); // sourceId -> { at, table }

function toTable(raw) {
  const rows = (raw || []).filter((r) => Array.isArray(r) && r.some((c) => String(c ?? '').trim() !== ''));
  if (!rows.length) return { headers: [], rows: [] };
  const cut = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_CELL);
  const width = Math.min(MAX_COLS, Math.max(...rows.slice(0, 50).map((r) => r.length)));
  const headers = Array.from({ length: width }, (_, i) => cut(rows[0][i]) || 'Kolom ' + (i + 1));
  const body = rows.slice(1, MAX_ROWS + 1).map((r) => Array.from({ length: width }, (_, i) => cut(r[i])));
  return { headers, rows: body };
}

async function fetchRaw(src) {
  if (src.kind === 'csv_link') {
    const res = await gfetch(csvUrlFrom(src.url), { redirect: 'follow' });
    if (!res.ok) throw new Error(res.status === 404 || res.status === 403 ? 'Spreadsheet tidak bisa dibaca. Pastikan akses link diatur "Siapa saja yang memiliki link: Pelihat".' : 'Google membalas HTTP ' + res.status);
    const ct = String(res.headers.get('content-type') || '');
    if (ct.includes('text/html')) throw new Error('Spreadsheet tidak bisa dibaca. Pastikan akses link diatur "Siapa saja yang memiliki link: Pelihat".');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 5 * 1024 * 1024) throw new Error('Spreadsheet terlalu besar (maks. 5 MB)');
    return parseCsv(buf.toString('utf8'));
  }
  const conn = await one('SELECT id, refresh_token_enc FROM google_connections WHERE id=?', [src.connection_id]);
  if (!conn) throw new Error('Akun Google belum terhubung');
  const token = await accessToken(conn);
  const range = src.sheet_title ? encodeURIComponent("'" + String(src.sheet_title).replace(/'/g, "''") + "'") : null;
  let useRange = range;
  if (!useRange) {
    const meta = await sheetsApi(token, `${src.spreadsheet_id}?fields=sheets.properties.title`);
    const first = meta.sheets && meta.sheets[0] && meta.sheets[0].properties.title;
    if (!first) throw new Error('Spreadsheet kosong');
    useRange = encodeURIComponent("'" + first.replace(/'/g, "''") + "'");
  }
  const d = await sheetsApi(token, `${src.spreadsheet_id}/values/${useRange}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`);
  return d.values || [];
}

async function load(src, { fresh = false } = {}) {
  const ttl = Math.max(0, Math.min(3600, Number(src.cache_seconds) || 0)) * 1000;
  const hit = cache.get(src.id);
  if (!fresh && hit && Date.now() - hit.at < ttl) return hit.table;
  try {
    const table = toTable(await fetchRaw(src));
    cache.set(src.id, { at: Date.now(), table });
    await q("UPDATE data_sources SET last_status='ok', last_error=NULL, last_ok_at=NOW() WHERE id=?", [src.id]).catch(() => {});
    return table;
  } catch (e) {
    const msg = String(e.message || e).slice(0, 250);
    await q("UPDATE data_sources SET last_status='error', last_error=? WHERE id=?", [msg, src.id]).catch(() => {});
    // data lama yang masih tersimpan lebih baik daripada tanpa data, tetapi hanya sampai 10 menit
    if (hit && Date.now() - hit.at < 600000) return hit.table;
    throw e;
  }
}

// ---------- memilih baris relevan ----------
const STOP = new Set(['yang', 'dan', 'di', 'ke', 'dari', 'untuk', 'apa', 'ada', 'ga', 'gak', 'nggak', 'tidak', 'berapa', 'harga', 'harganya', 'stok', 'stock', 'ready', 'kak', 'min', 'admin', 'mau', 'tanya', 'nanya', 'bisa', 'apakah', 'masih', 'ini', 'itu', 'dong', 'ya', 'yg', 'sih', 'saya', 'aku', 'pak', 'bu', 'kakak', 'halo', 'hai', 'tolong', 'info']);
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const tokens = (s) => norm(s).split(/[^a-z0-9]+/).filter((w) => w && (w.length > 1 || /\d/.test(w)) && !STOP.has(w));

function pickRows(table, queryText, limit = 15) {
  const all = table.rows;
  if (all.length <= 40) return { rows: all, matched: true, total: all.length };
  const qt = [...new Set(tokens(queryText))];
  if (!qt.length) return { rows: all.slice(0, limit), matched: false, total: all.length };
  const scored = [];
  all.forEach((r, i) => {
    const hay = norm(r.join(' | '));
    let sc = 0;
    for (const w of qt) { if (hay.includes(w)) sc += w.length >= 4 ? 2 : 1; }
    if (sc) scored.push({ r, sc, i });
  });
  scored.sort((a, b) => b.sc - a.sc || a.i - b.i);
  return { rows: scored.slice(0, limit).map((x) => x.r), matched: scored.length > 0, total: all.length };
}

function formatRows(table, picked) {
  const head = table.headers.join(' | ');
  const lines = [];
  let used = head.length;
  for (const r of picked.rows) {
    const line = r.join(' | ');
    if (used + line.length + 1 > PROMPT_CHARS) break;
    lines.push(line); used += line.length + 1;
  }
  return head + '\n' + lines.join('\n');
}

const sourceOf = (id) => (id ? one('SELECT * FROM data_sources WHERE id=?', [id]) : null);

/**
 * Teks DATA untuk disisipkan ke prompt AI. Tidak pernah melempar error: bila gagal, AI diberi tahu agar tidak menebak.
 */
async function promptFor(sourceId, userTexts) {
  const src = await sourceOf(sourceId);
  if (!src) return '';
  try {
    const table = await load(src);
    if (!table.headers.length) return 'DATA SPREADSHEET: (kosong)';
    const picked = pickRows(table, userTexts);
    const note = picked.matched
      ? (picked.rows.length < picked.total ? `Menampilkan ${picked.rows.length} baris paling relevan dari ${picked.total} baris.` : `Seluruh ${picked.total} baris ditampilkan.`)
      : `Tidak ada baris yang cocok dengan pertanyaan pelanggan (dari ${picked.total} baris). Jika pelanggan menanyakan produk tertentu, katakan datanya tidak ditemukan dan tawarkan bantuan tim kami.`;
    return `DATA SPREADSHEET "${src.name}" (dibaca langsung beberapa saat lalu; gunakan ini untuk harga, stok, dan ketersediaan, dan abaikan angka lama di INFORMASI bila berbeda):\n${note}\n${picked.matched ? formatRows(table, picked) : table.headers.join(' | ')}`;
  } catch (e) {
    return `DATA SPREADSHEET: sedang tidak bisa dibaca (${String(e.message || e).slice(0, 100)}). Jangan menyebut harga atau stok dari ingatan. Untuk pertanyaan harga atau stok, balas bahwa tim kami akan membantu dan akhiri dengan tag serah terima.`;
  }
}

// ---------- CRUD ----------
const publicSource = (s) => ({
  id: s.id, kind: s.kind, name: s.name, sheet_title: s.sheet_title || null, spreadsheet_id: s.spreadsheet_id || null,
  url: s.kind === 'csv_link' ? s.url : null, cache_seconds: s.cache_seconds, last_status: s.last_status, last_error: s.last_error || null, last_ok_at: s.last_ok_at,
  edit_url: s.kind === 'google_sheet' && s.spreadsheet_id ? 'https://docs.google.com/spreadsheets/d/' + s.spreadsheet_id : (s.kind === 'csv_link' ? s.url : null),
});

async function listFor(userId) {
  return (await q('SELECT * FROM data_sources WHERE user_id=? ORDER BY created_at DESC', [userId])).map(publicSource);
}

async function own(userId, id) {
  const s = await one('SELECT * FROM data_sources WHERE id=? AND user_id=?', [id, userId]);
  if (!s) throw httpError(404, 'Sumber data tidak ditemukan');
  return s;
}

const cleanName = (n, fallback) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, 120) || fallback;
const MAX_SOURCES = 10;

async function createGoogle(userId, { file_id, name, sheet_title }) {
  const conn = await connectionOf(userId);
  if (!conn) throw httpError(400, 'Akun Google belum terhubung');
  if ((await one('SELECT COUNT(*) AS n FROM data_sources WHERE user_id=?', [userId])).n >= MAX_SOURCES) throw httpError(422, `Maksimal ${MAX_SOURCES} sumber data`);
  const info = await listTabs(userId, file_id).catch((e) => { throw httpError(e.status || 400, e.message); });
  const tab = sheet_title && info.tabs.includes(sheet_title) ? sheet_title : info.tabs[0] || null;
  const id = uuid();
  await q("INSERT INTO data_sources (id, user_id, connection_id, kind, name, spreadsheet_id, sheet_title) VALUES (?,?,?,'google_sheet',?,?,?)",
    [id, userId, conn.id, cleanName(name, info.title || 'Spreadsheet'), file_id, tab]);
  return { source: publicSource(await own(userId, id)), tabs: info.tabs };
}

async function createLink(userId, { url, name }) {
  if ((await one('SELECT COUNT(*) AS n FROM data_sources WHERE user_id=?', [userId])).n >= MAX_SOURCES) throw httpError(422, `Maksimal ${MAX_SOURCES} sumber data`);
  const csv = csvUrlFrom(url); // validasi
  const id = uuid();
  await q("INSERT INTO data_sources (id, user_id, kind, name, url) VALUES (?,?,'csv_link',?,?)", [id, userId, cleanName(name, 'Spreadsheet'), String(url).trim().slice(0, 600)]);
  const src = await own(userId, id);
  try { await load(src, { fresh: true }); } catch (e) {
    await q('DELETE FROM data_sources WHERE id=?', [id]);
    throw httpError(422, e.message);
  }
  void csv;
  return { source: publicSource(await own(userId, id)) };
}

async function update(userId, id, b) {
  const s = await own(userId, id);
  const sets = []; const vals = [];
  if (b.name !== undefined) { sets.push('name=?'); vals.push(cleanName(b.name, s.name)); }
  if (b.cache_seconds !== undefined) {
    const n = parseInt(b.cache_seconds, 10);
    if (!Number.isFinite(n) || n < 0 || n > 3600) throw httpError(422, 'Lama cache harus 0 sampai 3600 detik');
    sets.push('cache_seconds=?'); vals.push(n);
  }
  if (b.sheet_title !== undefined && s.kind === 'google_sheet') {
    const info = await listTabs(userId, s.spreadsheet_id).catch((e) => { throw httpError(e.status || 400, e.message); });
    if (!info.tabs.includes(b.sheet_title)) throw httpError(422, 'Tab tidak ditemukan di spreadsheet');
    sets.push('sheet_title=?'); vals.push(b.sheet_title);
  }
  if (sets.length) await q(`UPDATE data_sources SET ${sets.join(', ')} WHERE id=?`, [...vals, id]);
  cache.delete(id);
  return publicSource(await own(userId, id));
}

async function remove(userId, id) {
  await own(userId, id);
  await q('DELETE FROM data_sources WHERE id=?', [id]);
  cache.delete(id);
}

async function test(userId, id) {
  const s = await own(userId, id);
  let table;
  try { table = await load(s, { fresh: true }); } catch (e) { throw httpError(422, e.message); }
  return { headers: table.headers, rows: table.rows.slice(0, 5), total: table.rows.length };
}

async function pickerConfig(userId) {
  const conn = await connectionOf(userId);
  if (!conn) throw httpError(400, 'Akun Google belum terhubung');
  const token = await accessToken(conn).catch((e) => { throw httpError(400, e.message); });
  return { token, clientId: cfg.GOOGLE_CLIENT_ID, apiKey: cfg.GOOGLE_API_KEY, appId: cfg.GOOGLE_PROJECT_NUMBER };
}

const newState = () => crypto.randomBytes(24).toString('hex');

module.exports = {
  enabled, pickerReady, authUrl, connect, connectionOf, disconnect, listTabs, listFor, own, createGoogle, createLink, update, remove, test,
  pickerConfig, promptFor, newState, csvUrlFrom, parseCsv, toTable, pickRows, formatRows, publicSource, load,
};

// Penerjemah template sisi-server: mengganti teks Indonesia di sumber EJS (node teks, atribut, string di <script>)
// dengan padanan Inggris dari kamus, sebelum template dikompilasi. Dipakai untuk dashboard (app) dan dokumentasi (docs).
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');

const norm = (s) => s.replace(/\s+/g, ' ').trim();
const DICT = {};      // dashboard + pesan server
const DICT_DOCS = {}; // dokumentasi API (kamus tersendiri agar kata yang sama tidak bentrok artinya)
function load() {
  const into = (target, f) => { const o = require(f); Object.keys(o).forEach((k) => { target[norm(k)] = o[k]; }); };
  ['./en_msgs', './en_app'].forEach((f) => { into(DICT, f); });
  ['./en_app', './en_msgs', './en_docs'].forEach((f) => { into(DICT_DOCS, f); });
}
load();
let ACTIVE = DICT;
const pick = (core) => (Object.prototype.hasOwnProperty.call(ACTIVE, core) ? ACTIVE[core] : undefined);

function textPiece(t) {
  if (!t.trim()) return t;
  const lead = t.match(/^\s*/)[0], trail = t.match(/\s*$/)[0];
  const r = pick(norm(t));
  return r === undefined ? t : lead + r + trail;
}
function textRun(t) { return t.split(/(\x01\d+\x02)/).map((p) => (/^\x01\d+\x02$/.test(p) ? p : textPiece(p))).join(''); }
function attrTag(tag) {
  return tag.replace(/\b(placeholder|title|aria-label|alt|data-title|data-confirm|data-lang)="([^"]*)"/g, (m, a, v) => {
    const r = pick(norm(v));
    if (r !== undefined) return a + '="' + r.replace(/"/g, '&quot;') + '"';
    if (v.indexOf('\x01') >= 0) return a + '="' + textRun(v).replace(/"/g, '&quot;') + '"';
    return m;
  });
}
function htmlTr(s) { return s.replace(/(<[^>]*>)|([^<]+)/g, (m, tag, text) => (tag ? attrTag(tag) : textRun(text))); }

function htmlInString(un) {
  return un.replace(/<[^<>]*>/g, (tg) => attrTag(tg)).replace(/(^|>)([^<>]+)(?=<|$)/g, (mm, g1, t) => g1 + textPiece(t));
}
const REGEX_PREV = '(,=:[!&|?{};+-*%<>~^';

// Penerjemah kode JS: memindai karakter demi karakter (string, template bersarang, komentar, regex) agar tidak salah pasang kutip
function jsTr(src) { return scanCode(src, 0, false).out; }

function scanCode(src, i, untilBrace) {
  let out = ''; let depth = 0; let prev = '';
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { let j = src.indexOf('\n', i); if (j < 0) j = n; out += src.slice(i, j); i = j; continue; }
    if (c === '/' && src[i + 1] === '*') { let j = src.indexOf('*/', i + 2); j = j < 0 ? n : j + 2; out += src.slice(i, j); i = j; continue; }
    if (c === '/' && (prev === '' || REGEX_PREV.indexOf(prev) >= 0 || /\b(return|typeof|case)$/.test(out.trimEnd().slice(-8)))) {
      let j = i + 1, inCls = false;
      while (j < n) { const d = src[j]; if (d === '\\') { j += 2; continue; } if (d === '\n') break; if (d === '[') inCls = true; else if (d === ']') inCls = false; else if (d === '/' && !inCls) { j++; break; } j++; }
      while (j < n && /[a-z]/i.test(src[j])) j++;
      out += src.slice(i, j); i = j; prev = ')'; continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') { if (src[j] === '\\') j++; j++; }
      if (src[j] === c) {
        const body = src.slice(i + 1, j);
        out += strLit(c, body); i = j + 1; prev = ')'; continue;
      }
      out += c; i++; continue;
    }
    if (c === '`') { const r = scanTemplate(src, i + 1); out += r.out; i = r.end; prev = ')'; continue; }
    if (untilBrace) { if (c === '{') depth++; else if (c === '}') { if (depth === 0) return { out, end: i }; depth--; } }
    out += c; if (!/\s/.test(c)) prev = c; i++;
  }
  return { out, end: i };
}

function escFor(q, x) { return q === '`' ? x.replace(/`/g, '\\`') : x.split(q).join('\\' + q); }
function strLit(q, body) {
  if (!/[A-Za-z]{2}/.test(body)) return q + body + q;
  const un = body.replace(/\\(['"`])/g, '$1');
  const r = pick(norm(un));
  if (r !== undefined) return q + body.match(/^\s*/)[0] + escFor(q, r) + body.match(/\s*$/)[0] + q;
  if (un.indexOf('<') >= 0 || un.length > 3) {
    const out = htmlInString(un);
    if (out !== un) return q + escFor(q, out) + q;
  }
  return q + body + q;
}
function scanTemplate(src, i) {
  const parts = []; let cur = ''; const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '\\') { cur += src.slice(i, i + 2); i += 2; continue; }
    if (c === '`') { i++; parts.push({ t: cur }); break; }
    if (c === '$' && src[i + 1] === '{') {
      parts.push({ t: cur }); cur = '';
      const r = scanCode(src, i + 2, true);
      parts.push({ e: r.out, raw: src.slice(i + 2, r.end) }); i = r.end + 1; continue;
    }
    cur += c; i++;
  }
  if (cur && !parts.length) parts.push({ t: cur });
  const rawBody = parts.map((p) => (p.e !== undefined ? '${' + p.raw + '}' : p.t)).join('');
  if (/[A-Za-z]{2}/.test(rawBody)) {
    const r = pick(norm(rawBody.replace(/\\`/g, '`')));
    if (r !== undefined) return { out: '`' + escFor('`', r) + '`', end: i };
  }
  const out = parts.map((p) => (p.e !== undefined ? '${' + p.e + '}' : (/[A-Za-z]{2}/.test(p.t) ? escFor('`', htmlInString(p.t.replace(/\\`/g, '`'))) : p.t))).join('');
  return { out: '`' + out + '`', end: i };
}

function translateSource(src) {
  src = src.replace(/'id-ID'/g, "'en-US'");
  const ej = [];
  let s = src.replace(/<%[\s\S]*?%>/g, (m) => { ej.push(m); return '\x01' + (ej.length - 1) + '\x02'; });
  s = s.split(/(<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>)/i).map((p) => {
    if (/^<script/i.test(p)) return p.replace(/^(<script\b[^>]*>)([\s\S]*)(<\/script>)$/i, (m, o, body, c) => o + jsTr(body) + c);
    if (/^<style/i.test(p)) return p;
    return htmlTr(p);
  }).join('');
  return s.replace(/\x01(\d+)\x02/g, (m, i) => { const e = ej[Number(i)]; return e.startsWith('<%#') ? e : '<%' + jsTr(e.slice(2, -2)).replace(/^/, '') + '%>'; });
}

const TRANSLATE_DIRS = [path.sep + 'views' + path.sep + 'app' + path.sep, path.sep + 'views' + path.sep + 'docs' + path.sep];
let CUR = 'id';
const store = new Map();
function install() {
  ejs.fileLoader = (p) => {
    const raw = fs.readFileSync(p, 'utf8');
    if (CUR !== 'en' || !TRANSLATE_DIRS.some((d) => p.includes(d))) return raw;
    ACTIVE = p.includes(path.sep + 'views' + path.sep + 'docs' + path.sep) ? DICT_DOCS : DICT;
    const out = translateSource(raw); ACTIVE = DICT;
    return out;
  };
  ejs.cache = {
    get: (k) => store.get(CUR + '|' + k),
    set: (k, v) => store.set(CUR + '|' + k, v),
    remove: (k) => store.delete(CUR + '|' + k),
    reset: () => store.clear(),
  };
}
// Mesin view untuk Express
function engine(file, opts, cb) {
  CUR = opts && opts.lang === 'en' ? 'en' : 'id';
  ejs.renderFile(file, opts, cb);
}
// Terjemahan file JS statis (ui.js, bot-editor.js) untuk bahasa Inggris
const jsCache = new Map();
let JSRE = null; let JSMAP = null;
function jsRegex() {
  if (JSRE) return JSRE;
  JSMAP = require('./en_js');
  const keys = Object.keys(JSMAP).sort((a, b) => b.length - a.length);
  const esc = (k) => k.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  JSRE = new RegExp(keys.map((k) => (/^\w/.test(k) ? '\\b' : '') + esc(k) + (/\w$/.test(k.trim()) ? '\\b' : '')).join('|'), 'g');
  JSMAP = Object.fromEntries(Object.entries(JSMAP).map(([k, v]) => [k.trim().replace(/\s+/g, ' '), v]));
  return JSRE;
}
function translateJsFile(file) {
  const st = fs.statSync(file);
  const k = file + '|' + st.mtimeMs;
  if (!jsCache.has(k)) {
    const re = jsRegex();
    jsCache.set(k, fs.readFileSync(file, 'utf8').replace(re, (m) => { const r = JSMAP[m.replace(/\s+/g, ' ')]; return r === undefined ? m : r; }));
  }
  return jsCache.get(k);
}

function translateSourceFor(file, src) { ACTIVE = file.includes(path.sep + 'docs' + path.sep) ? DICT_DOCS : DICT; try { return translateSource(src); } finally { ACTIVE = DICT; } }
module.exports = { DICT_DOCS, translateSourceFor, install, engine, translateSource, translateJsFile, DICT, norm };

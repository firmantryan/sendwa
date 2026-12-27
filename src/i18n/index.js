// Bahasa antarmuka publik (setup, masuk). Default: DEFAULT_LANG di .env. Teks Indonesia dipakai sebagai kunci.
const cfg = require('../config');
const EN = require('./en');

const LANGS = ['en', 'id'];
const DEFAULT = LANGS.includes(cfg.DEFAULT_LANG) ? cfg.DEFAULT_LANG : 'en';

function parseCookie(h) {
  const o = {};
  String(h || '').split(';').forEach((p) => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return o;
}

const tidy = require('./en_issues');
const MSG = require('./transform').DICT;
const PREFIX = Object.keys(MSG).filter((k) => /[:\s]$/.test(k) || k.endsWith(':')).sort((a, b) => b.length - a.length);
const translate = (lang, s) => {
  if (lang !== 'en' || typeof s !== 'string') return s;
  if (EN[s] !== undefined) return EN[s];
  const k = s.replace(/\s+/g, ' ').trim();
  if (Object.prototype.hasOwnProperty.call(MSG, k)) return MSG[k];
  // pesan dengan akhiran dinamis, mis. "Nomor tidak valid: 0812"
  for (const p of PREFIX) { if (s.startsWith(p) && s.length > p.length) return MSG[p] + s.slice(p.length); }
  return s;
};

function middleware(req, res, next) {
  let lang = null;
  const q = req.query && req.query.lang;
  if (req.method === 'GET' && LANGS.includes(q)) {
    const opts = { maxAge: 365 * 24 * 3600 * 1000, sameSite: 'lax', secure: cfg.SECURE_COOKIE, path: '/' };
    res.cookie('lang', q, opts);
    const u = new URL(req.originalUrl, 'http://x');
    u.searchParams.delete('lang');
    return res.redirect(302, u.pathname + (u.search || '') + (u.hash || ''));
  }
  lang = parseCookie(req.headers.cookie).lang;
  if (!LANGS.includes(lang)) lang = DEFAULT;
  req.lang = lang;
  res.locals.lang = lang;
  res.locals.t = (s) => translate(lang, s);
  res.locals.tj = (s) => JSON.stringify(translate(lang, s)); // untuk string di dalam <script>
  if (lang === 'en') {
    const origRender = res.render.bind(res);
    res.render = (view, opts, cb) => {
      if (opts && typeof opts === 'object' && typeof opts !== 'function') {
        opts = Object.assign({}, opts);
        if (opts.graph && Array.isArray(opts.graph.issues)) opts.graph = { ...opts.graph, issues: opts.graph.issues.map((x) => ({ ...x, text: tidy(x.text) })) };
        ['title', 'subtitle'].forEach((k) => { if (typeof opts[k] === 'string') opts[k] = translate('en', opts[k]); });
      }
      return origRender(view, opts, cb);
    };
  }
  if (lang === 'en' && !req.path.startsWith('/api/')) {
    const orig = res.json.bind(res);
    res.json = (b) => {
      if (b && typeof b === 'object' && !Array.isArray(b)) {
        b = Object.assign({}, b);
        if (typeof b.error === 'string') b.error = translate('en', b.error);
        if (typeof b.message === 'string') b.message = translate('en', b.message);
        for (const k of ['issues', 'events']) if (Array.isArray(b[k])) b[k] = b[k].map((x) => (x && typeof x.text === 'string' ? { ...x, text: tidy(x.text) } : x));
      }
      return orig(b);
    };
  }
  next();
}

module.exports = { middleware, translate, LANGS, DEFAULT };

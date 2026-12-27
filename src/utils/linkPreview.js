// Pratinjau link (judul + deskripsi) untuk pesan teks. Halaman diambil lewat jalur anti-SSRF karena
// teksnya bisa berasal dari luar (mis. bot yang mengulang isi pesan pelanggan).
const { safeRequest } = require('./safeUrl');

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const cp = (n, m) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m);
const decode = (s) => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(\w{2,8}));/gi, (m, d, h, n) => (d ? cp(Number(d), m) : h ? cp(parseInt(h, 16), m) : ENT[n.toLowerCase()] ?? m));
const clean = (s, max) => decode(String(s || '')).replace(/\s+/g, ' ').trim().slice(0, max);

function parse(html) {
  const meta = {};
  for (const [tag] of html.matchAll(/<meta\s[^>]{1,2000}>/gi)) {
    const name = (tag.match(/\b(?:property|name)\s*=\s*["']([^"']{1,60})["']/i) || [])[1];
    const c = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (name && c && meta[name.toLowerCase()] === undefined) meta[name.toLowerCase()] = c[1] ?? c[2];
  }
  const title = meta['og:title'] || meta['twitter:title'] || (html.match(/<title[^>]{0,200}>([^<]{1,500})/i) || [])[1];
  return { title: clean(title, 200), description: clean(meta['og:description'] || meta.description, 300) };
}

// null bila tidak ada link atau halamannya tidak bisa dibaca (pesan tetap terkirim tanpa pratinjau)
async function linkPreview(text) {
  const m = String(text || '').match(/https?:\/\/[^\s<>"']+/i);
  if (!m) return null;
  const url = m[0].replace(/[).,!?;:*_~]+$/, '');
  try {
    const res = await safeRequest(url, { timeoutMs: 4000, maxBytes: 1024 * 1024, maxRedirects: 3, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SendWA)', Accept: 'text/html' } });
    if (!res.ok || !/^text\/html/i.test(res.headers['content-type'] || '')) return null;
    const p = parse(res.body.toString('utf8'));
    return p.title ? { 'canonical-url': url, 'matched-text': url, title: p.title, description: p.description } : null;
  } catch { return null; }
}

module.exports = { linkPreview, parse };

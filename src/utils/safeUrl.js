// Perlindungan SSRF: URL yang diberikan pengguna (webhook, media, sumber data) hanya boleh menuju alamat publik.
// Pemeriksaan dilakukan pada alamat IP hasil resolusi DNS, dan diulang saat koneksi dibuat (mencegah DNS rebinding)
// serta pada setiap redirect. ALLOW_PRIVATE_URLS=1 mematikan pemeriksaan (hanya untuk pengembangan lokal).
const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');

const allowPrivate = () => process.env.ALLOW_PRIVATE_URLS === '1';

function blockedV4(o) {
  if (o.length !== 4 || o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = o;
  if (a === 0 || a === 10 || a === 127) return true; // "this host", privat, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local + metadata cloud
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // multicast, reserved, broadcast
  return false;
}

// IPv6 -> 16 byte; null bila tidak bisa dibaca
function parseV6(ip) {
  let s = ip.split('%')[0].toLowerCase();
  let tail = null;
  const m = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/); // bentuk ::ffff:1.2.3.4
  if (m) {
    const v4 = m[2].split('.').map(Number);
    if (v4.length !== 4 || v4.some((n) => !(n >= 0 && n <= 255))) return null;
    tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    s = m[1] + '0:0';
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = 8 - head.length - rest.length;
  if ((halves.length === 1 && fill !== 0) || fill < 0) return null;
  const words = [...head, ...Array(halves.length === 2 ? fill : 0).fill('0'), ...rest].map((h) => parseInt(h || '0', 16));
  if (words.length !== 8 || words.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  if (tail) { words[6] = tail[0]; words[7] = tail[1]; }
  return words;
}

function blockedV6(w) {
  const zero = (a, b) => w.slice(a, b).every((n) => n === 0);
  const v4of = (i) => [w[i] >> 8, w[i] & 255, w[i + 1] >> 8, w[i + 1] & 255];
  if (zero(0, 5) && (w[5] === 0 || w[5] === 0xffff)) { // ::, ::1, IPv4-compatible, IPv4-mapped
    if (w[5] === 0 && zero(6, 8)) return true; // :: dan ::1
    if (w[5] === 0 && w[6] === 0 && w[7] === 1) return true;
    return blockedV4(v4of(6));
  }
  if (w[0] === 0x64 && w[1] === 0xff9b && zero(2, 6)) return blockedV4(v4of(6)); // NAT64
  if (w[0] === 0x2002) return blockedV4(v4of(1)); // 6to4
  if (w[0] === 0x2001 && w[1] === 0) return true; // Teredo
  if ((w[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((w[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((w[0] & 0xff00) === 0xff00) return true; // multicast
  if (w[0] === 0x2001 && w[1] === 0xdb8) return true; // dokumentasi
  return false;
}

// true bila alamat BUKAN unicast publik (bila ragu: blokir)
function isBlockedIp(ip) {
  const v = net.isIP(ip);
  if (v === 4) return blockedV4(ip.split('.').map(Number));
  if (v === 6) { const w = parseV6(ip); return !w || blockedV6(w); }
  return true;
}

function parseHttp(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw new Error('URL tidak valid'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('URL harus diawali http:// atau https://');
  if (u.username || u.password) throw new Error('URL tidak boleh memuat user/password');
  return u;
}
const bare = (u) => (u.hostname.startsWith('[') ? u.hostname.slice(1, -1) : u.hostname);

// Periksa URL + resolusi DNS-nya. Melempar Error bila menuju alamat internal.
async function assertPublicUrl(raw, lookupAll = (h) => dns.promises.lookup(h, { all: true })) {
  const u = parseHttp(raw);
  if (allowPrivate()) return u;
  const host = bare(u);
  if (host.toLowerCase() === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) throw new Error('URL mengarah ke alamat internal');
  const ips = net.isIP(host) ? [host] : (await lookupAll(host)).map((a) => a.address);
  if (!ips.length) throw new Error('Host tidak ditemukan');
  if (ips.some(isBlockedIp)) throw new Error('URL mengarah ke alamat internal/privat');
  return u;
}

// lookup untuk koneksi: alamat divalidasi tepat saat dipakai, jadi tidak bisa dialihkan setelah pemeriksaan
function guardedLookup(host, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  dns.lookup(host, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    const ok = (addrs || []).filter((a) => !isBlockedIp(a.address));
    if (!ok.length || ok.length !== addrs.length) return cb(new Error('URL mengarah ke alamat internal/privat'));
    if (opts && opts.all) return cb(null, ok);
    return cb(null, ok[0].address, ok[0].family);
  });
}

/**
 * Permintaan HTTP ke URL pengguna dengan perlindungan SSRF.
 * opt: { method, headers, body, timeoutMs, maxBytes, maxRedirects }
 * Hasil: { status, ok, headers, body: Buffer }
 */
async function safeRequest(raw, opt = {}) {
  const { method = 'GET', headers = {}, body = null, timeoutMs = 10000, maxBytes = 5 * 1024 * 1024, maxRedirects = 0 } = opt;
  let url = raw;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const u = parseHttp(url);
    if (!allowPrivate()) {
      const host = bare(u);
      if (net.isIP(host) && isBlockedIp(host)) throw new Error('URL mengarah ke alamat internal/privat');
      if (host.toLowerCase() === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) throw new Error('URL mengarah ke alamat internal');
    }
    const res = await once(u, { method, headers, body, timeoutMs, maxBytes });
    if (res.status >= 300 && res.status < 400 && res.headers.location && hop < maxRedirects) {
      url = new URL(res.headers.location, u).toString();
      continue;
    }
    return res;
  }
  throw new Error('Terlalu banyak pengalihan (redirect)');
}

function once(u, { method, headers, body, timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const h = { ...headers };
    if (body != null && h['Content-Length'] == null && h['content-length'] == null) h['Content-Length'] = Buffer.byteLength(body);
    const req = lib.request(u, { method, headers: h, lookup: allowPrivate() ? undefined : guardedLookup, timeout: timeoutMs }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(new Error('Respons terlalu besar')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(Object.assign(new Error('Timeout'), { name: 'TimeoutError' })));
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

module.exports = { isBlockedIp, assertPublicUrl, safeRequest, guardedLookup };

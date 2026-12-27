// Memecah balasan panjang menjadi 1-3 gelembung, seperti orang mengetik beberapa kalimat berurutan.
// Pesan pendek, menu bernomor/berbutir, dan teks tanpa jeda paragraf yang jelas tidak dipecah.
const SHORT = 280;
const MAX = 3;

function mergeSmallest(parts) {
  const p = parts.slice();
  while (p.length > MAX) {
    let best = 0;
    let bestLen = Infinity;
    for (let i = 0; i < p.length - 1; i++) {
      const l = p[i].length + p[i + 1].length;
      if (l < bestLen) { bestLen = l; best = i; }
    }
    p.splice(best, 2, p[best] + '\n\n' + p[best + 1]);
  }
  return p;
}

function bySentence(t) {
  if (t.length < 420) return [t];
  const sents = t.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sents.length < 3) return [t];
  const target = Math.ceil(t.length / Math.min(MAX, Math.ceil(t.length / 260)));
  const out = [];
  let cur = '';
  for (const s of sents) {
    if (cur && (cur + ' ' + s).length > target * 1.25) { out.push(cur); cur = s; } else cur = cur ? cur + ' ' + s : s;
  }
  if (cur) out.push(cur);
  return out;
}

function splitBubbles(text) {
  const t = String(text == null ? '' : text).trim();
  if (t.length < SHORT) return [t];
  if (/^\s*(\d{1,2}[.)]|[-•*])\s/m.test(t)) return [t]; // menu: biarkan utuh
  const paras = t.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  const parts = paras.length > 1 ? paras : bySentence(t);
  return mergeSmallest(parts);
}

module.exports = { splitBubbles };

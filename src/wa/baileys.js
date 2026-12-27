// Baileys v7 adalah modul ESM; dimuat sekali saat server start lalu dipakai sinkron.
let mod = null;

async function loadBaileys() {
  if (!mod) mod = await import('@whiskeysockets/baileys');
  return mod;
}

function B() {
  if (!mod) throw new Error('Baileys belum dimuat. Panggil loadBaileys() saat start.');
  return mod;
}

module.exports = { loadBaileys, B };

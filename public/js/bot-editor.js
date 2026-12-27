/* Editor bot: kanvas alur (seperti n8n), panel properti (termasuk pengaturan tiap node AI), simulator, tab Model AI & pengaturan */
(function () {
  'use strict';
  const D = JSON.parse(document.getElementById('botData').textContent);
  const BOT = D.bot;
  const $ = (id) => document.getElementById(id);
  const esc = UI.esc;

  // ---------- model ----------
  let nodes = D.graph.nodes;
  let edges = D.graph.edges;
  let issues = D.graph.issues || [];
  let sel = null;                  // { kind: 'node'|'edge', id }
  const dirty = { graph: false, settings: false };

  const W = 230, PORT_Y = 24;
  const TYPES = {
    start: { label: 'Mulai', icon: 'flag' },
    message: { label: 'Pesan', icon: 'message-square-text' },
    ai: { label: 'AI', icon: 'sparkles' },
    handoff: { label: 'Hubungi CS', icon: 'headset' },
    webhook: { label: 'Webhook', icon: 'webhook' },
    global: { label: 'Global', icon: 'zap' },
    if: { label: 'IF', icon: 'split' },
    switch: { label: 'Switch', icon: 'git-fork' },
    ask: { label: 'Tanya', icon: 'circle-help' },
    hours: { label: 'Jam', icon: 'clock' },
    delay: { label: 'Jeda', icon: 'timer' },
    set: { label: 'Atur data', icon: 'pencil-line' },
    label: { label: 'Label', icon: 'tag' },
    random: { label: 'Acak', icon: 'shuffle' },
    save: { label: 'Simpan', icon: 'database' },
    lookup: { label: 'Cek tiket', icon: 'search-check' },
    end: { label: 'Selesai', icon: 'circle-stop' },
    note: { label: 'Catatan', icon: 'sticky-note' },
  };
  // Palet tambah kotak, dikelompokkan: [tipe, nama, keterangan]
  const PALETTE = [
    ['Percakapan', [['message', 'Pesan', 'Kirim teks, gambar, video, dokumen, audio, tombol, atau daftar'], ['ask', 'Tanya & simpan jawaban', 'Ajukan satu pertanyaan, periksa jawabannya, lalu simpan'], ['ai', 'Jawab dengan AI', 'AI menjawab dari knowledge yang Anda isi'], ['handoff', 'Hubungi CS', 'Serahkan percakapan ke tim'], ['end', 'Selesai', 'Akhiri percakapan, pesan berikutnya mulai dari awal']]],
    ['Logika', [['if', 'IF', 'Dua jalur: Ya atau Tidak'], ['switch', 'Switch', 'Banyak jalur, cocok untuk menu bernomor'], ['hours', 'Jam operasional', 'Jalur Buka atau Tutup, dengan hari libur'], ['random', 'Acak (A/B)', 'Bagi pelanggan ke beberapa jalur menurut bobot'], ['delay', 'Jeda', 'Tunggu beberapa detik sebelum pesan berikutnya'], ['global', 'Kata kunci global', 'Berlaku di tahap mana pun, mis. "menu"']]],
    ['Data pelanggan', [['set', 'Atur data', 'Simpan nilai ke data pelanggan'], ['label', 'Label', 'Pasang atau lepas label kontak'], ['save', 'Simpan data', 'Simpan isian ke menu Data Masuk + nomor tiket'], ['lookup', 'Cek tiket', 'Cari status tiket pelanggan'], ['webhook', 'Webhook', 'Hubungkan ke sistem lain atau n8n']]],
    ['Lainnya', [['note', 'Catatan', 'Catatan tim di kanvas, tidak dikirim']]],
  ];
  const isBranch = (n) => !!n && ['if', 'switch', 'ask', 'hours', 'lookup', 'random'].includes(n.type);
  const isPass = (n) => !!n && ['start', 'webhook', 'delay', 'set', 'label', 'save'].includes(n.type); // hanya meneruskan ke satu tujuan
  const NAMED = ['yes', 'no', 'else', 'ok', 'fail', 'timeout'];
  const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const MEDIA = { image: ['Gambar', 'image/*'], video: ['Video', 'video/mp4,video/*'], document: ['Dokumen', '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt,.zip'], audio: ['Audio', 'audio/*'] };
  const SYS_VARS = ['nama', 'nomor', 'bot', 'pesan', 'sapaan', 'tanggal', 'jam', 'hari'];
  const RESERVED = SYS_VARS.concat(['no_tiket', 'status_tiket', 'catatan_tiket']);
  const varName = (v) => { const x = String(v || '').toLowerCase().trim().replace(/[{}]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 40); return RESERVED.includes(x) ? '' : x; };
  const flowVars = () => { const s = new Set(); nodes.forEach((n) => { if (n.var_name && ['ask', 'message', 'set'].includes(n.type)) s.add(n.var_name); }); return [...s].sort(); };
  const labelNames = () => [...new Set((D.labels || []).map((l) => l.name).concat(nodes.filter((n) => n.type === 'label' && n.label_name).map((n) => n.label_name)))];
  const FIELD_LABEL = { pesan: 'Isi pesan pelanggan', nama: 'Nama pelanggan', nomor: 'Nomor pelanggan', tipe: 'Jenis pesan', jam: 'Jam sekarang', hari: 'Hari ini' };
  const OPS_TEXT = [['equals', 'sama dengan'], ['not_equals', 'tidak sama dengan'], ['contains', 'mengandung'], ['not_contains', 'tidak mengandung'], ['starts_with', 'diawali'], ['ends_with', 'diakhiri'], ['regex', 'pola regex'], ['empty', 'kosong'], ['not_empty', 'tidak kosong']];
  const OPS_JAM = [['between', 'di antara jam'], ['not_between', 'di luar jam'], ['gt', 'setelah jam'], ['lt', 'sebelum jam']];
  const OPS_HARI = [['equals', 'adalah'], ['not_equals', 'bukan']];
  const OPS_LABEL = [['equals', 'punya label'], ['not_equals', 'tidak punya label']];
  const OPS_VAR = OPS_TEXT.concat([['gt', 'lebih dari'], ['lt', 'kurang dari'], ['between', 'di antara angka']]);
  const isVar = (f) => String(f).startsWith('var:');
  const opsFor = (f) => (f === 'jam' ? OPS_JAM : f === 'hari' ? OPS_HARI : f === 'label' ? OPS_LABEL : isVar(f) ? OPS_VAR : OPS_TEXT);
  const fieldName = (f) => (f === 'label' ? 'Label kontak' : isVar(f) ? '{{' + String(f).slice(4) + '}}' : FIELD_LABEL[f] || f);
  const fieldOpts = (cur) => { const v = flowVars().map((x) => 'var:' + x); if (isVar(cur) && !v.includes(cur)) v.push(cur); return Object.keys(FIELD_LABEL).concat(['label'], v).map((k) => [k, fieldName(k)]); };
  const opLabel = (f, op) => (opsFor(f).find((o) => o[0] === op) || [0, op])[1];
  const noValue = (op) => op === 'empty' || op === 'not_empty';
  const valPh = (f, op) => (f === 'label' ? 'Pelanggan VIP' : isVar(f) && op === 'between' ? '1-5' : f === 'jam' ? (op === 'between' || op === 'not_between' ? '08:00-17:00' : '17:00') : f === 'hari' ? 'senin | selasa' : op === 'regex' ? '^(harga|biaya)' : f === 'nomor' ? '62812' : '9');
  const condText = (f, c) => `${FIELD_LABEL[f] ? FIELD_LABEL[f].replace(' pelanggan', '').replace(' sekarang', '').replace(' ini', '') : fieldName(f)} ${opLabel(f, c.operator)}${noValue(c.operator) ? '' : ' ' + short(c.value, 16)}`;
  const caseLabel = (c) => c.label || (c.value ? short(c.value, 16) : 'Kasus');
  function branchesOf(n) {
    const wait = Number(n.timeout_minutes) > 0 ? [{ key: 'timeout', label: 'Tidak dibalas' }] : [];
    switch (n.type) {
      case 'if': return [{ key: 'yes', label: 'Ya' }, { key: 'no', label: 'Tidak' }];
      case 'hours': return [{ key: 'yes', label: 'Buka' }, { key: 'no', label: 'Tutup' }];
      case 'lookup': return [{ key: 'yes', label: 'Ditemukan' }, { key: 'no', label: 'Tidak ditemukan' }];
      case 'ask': return [{ key: 'ok', label: 'Terjawab' }, { key: 'fail', label: 'Gagal terus' }].concat(wait);
      case 'message': return wait;
      case 'random': return (n.conds || []).map((c, i) => ({ key: 'case:' + c.id, label: (c.label || 'Jalur ' + (i + 1)) + ' · ' + share(n, c) + '%' }));
      case 'switch': return (n.conds || []).map((c) => ({ key: 'case:' + c.id, label: caseLabel(c) })).concat([{ key: 'else', label: 'Lainnya' }]);
      default: return [];
    }
  }
  const share = (n, c) => { const t = n.conds.reduce((a, x) => a + (Number(x.value) || 0), 0); return t ? Math.round((Number(c.value) || 0) / t * 100) : 0; };
  const edgeKey = (e) => (e.match_type === 'case' ? 'case:' + e.match_value : NAMED.includes(e.match_type) ? e.match_type : null);
  const uid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
  const byId = (id) => nodes.find((n) => n.id === id);
  const edgeById = (id) => edges.find((e) => e.id === id);
  const edgesFrom = (id) => edges.filter((e) => e.from === id);
  const hasIn = (n) => n.type !== 'start' && n.type !== 'global' && n.type !== 'note';
  const hasOut = (n) => !['handoff', 'end', 'note'].includes(n.type) && !isBranch(n);
  const short = (s, n = 22) => { s = String(s || '').replace(/\s+/g, ' '); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const nodeName = (n) => n.name || TYPES[n.type].label;
  const slug = (s) => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);

  function markDirty(what) {
    dirty[what || 'graph'] = true;
    $('btnSave').classList.add('dirty');
    if ((what || 'graph') === 'graph') { scheduleCheck(); scheduleHist(); drawMini(); }
  }
  const anyDirty = () => dirty.graph || dirty.settings;
  function clearDirty() { dirty.graph = dirty.settings = false; $('btnSave').classList.remove('dirty'); }

  // ---------- kanvas: tampilan ----------
  const cv = $('cv'), world = $('world'), nodesEl = $('nodes'), svg = $('edgesvg'), labelsEl = $('labels');
  const view = { x: 40, y: 70, z: 1 };
  function applyView() {
    world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.z})`;
    cv.style.backgroundSize = `${24 * view.z}px ${24 * view.z}px`;
    cv.style.backgroundPosition = `${view.x}px ${view.y}px`;
    $('zLbl').textContent = Math.round(view.z * 100) + '%';
    drawMini();
  }
  const toWorld = (cx, cy) => { const r = cv.getBoundingClientRect(); return { x: (cx - r.left - view.x) / view.z, y: (cy - r.top - view.y) / view.z }; };
  function zoomAt(cx, cy, f) {
    const r = cv.getBoundingClientRect();
    const nz = Math.min(1.6, Math.max(0.2, view.z * f));
    const k = nz / view.z;
    const px = cx - r.left, py = cy - r.top;
    view.x = px - (px - view.x) * k; view.y = py - (py - view.y) * k; view.z = nz;
    applyView();
  }
  function fit() {
    if (!nodes.length) { view.x = 40; view.y = 70; view.z = 1; return applyView(); }
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    nodes.forEach((n) => {
      const el = nodesEl.querySelector(`[data-id="${n.id}"]`);
      const h = el ? el.offsetHeight : 120;
      x1 = Math.min(x1, n.x); y1 = Math.min(y1, n.y); x2 = Math.max(x2, n.x + W); y2 = Math.max(y2, n.y + h);
    });
    const r = cv.getBoundingClientRect();
    const padX = 50, padTop = 80, padBot = 60;
    const z = Math.min(1, Math.max(0.25, Math.min((r.width - padX * 2) / (x2 - x1), (r.height - padTop - padBot) / (y2 - y1))));
    view.z = z;
    view.x = (r.width - (x2 - x1) * z) / 2 - x1 * z;
    view.y = padTop + (r.height - padTop - padBot - (y2 - y1) * z) / 2 - y1 * z;
    applyView();
  }
  function centerOn(n) {
    const r = cv.getBoundingClientRect();
    view.x = r.width / 2 - (n.x + W / 2) * view.z; view.y = r.height / 2 - (n.y + 60) * view.z;
    applyView();
  }

  // ---------- kanvas: node ----------
  function previewHtml(n) {
    switch (n.type) {
      case 'start': return '<div class="meta">Titik awal untuk percakapan baru. Sambungkan ke pesan pertama (biasanya menu).</div>';
      case 'global': return `<div class="meta">Berlaku di tahap mana pun. ${edgesFrom(n.id).length} aturan.</div>`;
      case 'ai': return `<div class="tx">${esc(n.body) || '<span class="empty-tx">(tanpa pesan pembuka)</span>'}</div><div class="meta" style="margin-top:6px">AI menjawab sampai aturan keluar cocok${n.is_fallback ? ' · <b>penjawab cadangan</b>' : ''}${n.ai_knowledge ? '' : ' · <span class="empty-tx">knowledge kosong</span>'}</div>`;
      case 'handoff': return `<div class="meta">Bot berhenti, percakapan diserahkan ke tim CS.</div>${n.body ? `<div class="tx" style="margin-top:6px">${esc(n.body)}</div>` : ''}`;
      case 'if': return `<div class="meta">${(n.conds || []).length ? (n.conds.map((c) => esc(condText(c.field, c))).join(n.cond_join === 'or' ? ' <b>ATAU</b> ' : ' <b>DAN</b> ')) : '<span class="empty-tx">Belum ada kondisi</span>'}</div>`;
      case 'switch': return `<div class="meta">Periksa: <b>${esc(fieldName(n.switch_field))}</b></div>`;
      case 'ask': return `${n.body ? `<div class="tx">${esc(n.body)}</div>` : '<div class="empty-tx">Pertanyaan masih kosong</div>'}<div class="meta" style="margin-top:6px">${n.var_name ? 'Simpan ke <b>' + esc('{{' + n.var_name + '}}') + '</b>' : '<span class="empty-tx">Nama data belum diisi</span>'}</div>`;
      case 'hours': return `<div class="meta">${(n.hours || []).length ? hoursText(n) : '<span class="empty-tx">Jam buka belum diisi</span>'}</div>`;
      case 'delay': return `<div class="meta">Tunggu <b>${Number(n.delay_seconds) || 3} detik</b></div>`;
      case 'set': return `<div class="meta">${n.var_name ? '<b>' + esc('{{' + n.var_name + '}}') + '</b> = ' + esc(short(n.var_value, 40)) : '<span class="empty-tx">Nama data belum diisi</span>'}</div>`;
      case 'label': return `<div class="meta">${n.label_name ? (n.label_op === 'remove' ? 'Lepas label' : 'Pasang label') + ' <b>' + esc(n.label_name) + '</b>' : '<span class="empty-tx">Label belum diisi</span>'}</div>`;
      case 'random': return '<div class="meta">Pelanggan dibagi acak menurut bobot.</div>';
      case 'save': return `<div class="meta">${n.form_name ? 'Ke <b>' + esc(n.form_name) + '</b>' + (n.var_value ? ': ' + esc(short(n.var_value, 40)) : '') : '<span class="empty-tx">Nama form belum diisi</span>'}</div>`;
      case 'lookup': return `<div class="meta">Nomor tiket dari <b>${esc('{{' + (n.var_name || 'pesan') + '}}')}</b></div>`;
      case 'end': return n.body ? `<div class="tx">${esc(n.body)}</div>` : '<div class="meta">Percakapan selesai tanpa pesan.</div>';
      case 'note': return `<div class="nt">${esc(n.body) || '<span class="empty-tx">Tulis catatan…</span>'}</div>`;
      case 'webhook': { let h = n.webhook_url || ''; try { h = new URL(h).host; } catch (e) { /* biarkan */ } return `<div class="meta">${h ? 'POST ke ' + esc(short(h, 30)) : '<span class="empty-tx">URL belum diisi</span>'}</div>`; }
      default: {
        let t;
        if (MEDIA[n.msg_type]) t = n.media_url ? `<div class="meta">📎 ${MEDIA[n.msg_type][0]}${n.media_filename ? ': ' + esc(short(n.media_filename, 24)) : ''}</div>${n.body && n.msg_type !== 'audio' ? `<div class="tx">${esc(n.body)}</div>` : ''}` : '<div class="empty-tx">Berkas belum diunggah</div>';
        else t = n.body ? `<div class="tx">${esc(n.body)}</div>` : '<div class="empty-tx">Isi pesan masih kosong</div>';
        if ((n.msg_type === 'buttons' || n.msg_type === 'list') && n.options.length) {
          t += '<div class="opts">' + n.options.slice(0, 4).map((o) => `<div>${esc(o.label)}</div>`).join('') + (n.options.length > 4 ? `<div>+${n.options.length - 4} lainnya</div>` : '') + '</div>';
        }
        return t;
      }
    }
  }
  function hoursText(n) {
    const by = {}; n.hours.forEach((h) => { (by[h.day] = by[h.day] || []).push(h.open + '-' + h.close); });
    return [1, 2, 3, 4, 5, 6, 0].filter((d) => by[d]).map((d) => `${HARI[d].slice(0, 3)} ${by[d].join(', ')}`).join('<br>') + ((n.holidays || []).length ? `<br>${n.holidays.length} hari libur` : '');
  }
  function branchRows(n) {
    return branchesOf(n).map((b) => `<div class="bn-br" data-key="${esc(b.key)}"><span class="bn-br-l">${esc(b.label)}</span><span class="bn-port out" data-port="${esc(b.key)}"></span></div>`).join('');
  }
  function nodeHtml(n) {
    const t = TYPES[n.type];
    if (n.type === 'note') return `<div class="bn-head hidden"><span class="bn-title"></span></div><div class="bn-body">${previewHtml(n)}</div>`;
    return `<div class="bn-head"><span class="bn-ic"><i data-lucide="${t.icon}"></i></span><span class="bn-title">${esc(nodeName(n))}</span><span class="bn-tag">${t.label}</span></div>
      <div class="bn-body">${previewHtml(n)}</div>${branchesOf(n).length ? `<div class="bn-brs">${branchRows(n)}</div>` : ''}${hasIn(n) ? '<span class="bn-port in"></span>' : ''}${hasOut(n) ? '<span class="bn-port out"></span>' : ''}`;
  }
  function paintBadges() {
    const lv = {};
    issues.forEach((i) => { if (i.node_id) lv[i.node_id] = i.level === 'error' ? 'error' : (lv[i.node_id] || 'warn'); });
    nodesEl.querySelectorAll('.bn').forEach((el) => {
      el.classList.toggle('err', lv[el.dataset.id] === 'error');
      el.classList.toggle('warn', lv[el.dataset.id] === 'warn');
    });
    const er = issues.filter((i) => i.level === 'error').length, wr = issues.filter((i) => i.level !== 'error').length;
    const b = $('issBtn');
    b.classList.toggle('bad', er > 0); b.classList.toggle('warn', !er && wr > 0); b.classList.toggle('good', !er && !wr);
    $('issTxt').textContent = er ? `${er} masalah` : wr ? `${wr} saran` : 'Alur OK';
  }
  function renderNode(n) {
    let el = nodesEl.querySelector(`[data-id="${n.id}"]`);
    if (!el) {
      el = document.createElement('div');
      el.dataset.id = n.id;
      nodesEl.appendChild(el);
    }
    el.className = `bn t-${n.type}${n.type === 'note' ? ' nc-' + (n.color || 'yellow') : ''}${hasIn(n) ? '' : ' no-in'}${isSel(n.id) ? ' sel' : ''}${simNode === n.id ? ' simact' : ''}`;
    el.style.left = n.x + 'px'; el.style.top = n.y + 'px';
    el.innerHTML = nodeHtml(n);
    UI.icons();
    return el;
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => edges.forEach(layoutEdge));
  function renderAllNodes() {
    nodesEl.innerHTML = '';
    nodes.forEach(renderNode);
    paintBadges();
    drawEdges();
    if (typeof paintAiMarks === 'function') paintAiMarks();
    paintStats();
  }

  // ---------- kanvas: garis aturan ----------
  function portOut(n, key) {
    if (key) {
      const nel = nodesEl.querySelector(`[data-id="${n.id}"]`);
      const row = nel && Array.from(nel.querySelectorAll('.bn-br')).find((r) => r.dataset.key === key);
      if (row && nel.offsetHeight) { let y = 0, o = row; while (o && o !== nel) { y += o.offsetTop; o = o.offsetParent; } return { x: n.x + W, y: n.y + y + row.offsetHeight / 2 }; }
    }
    return { x: n.x + W, y: n.y + PORT_Y };
  }
  const portIn = (n) => ({ x: n.x, y: n.y + PORT_Y });
  function edgeLabel(e) {
    const from = byId(e.from);
    const sibs = edgesFrom(e.from);
    const rules = sibs.filter((x) => !edgeKey(x));
    const pre = rules.length > 1 && !edgeKey(e) && !isBranch(from) ? (rules.indexOf(e) + 1) + '. ' : '';
    let bad = false; let txt;
    switch (e.match_type) {
      case 'yes': case 'no': case 'else': case 'ok': case 'fail': case 'timeout': { const b = from && branchesOf(from).find((x) => x.key === e.match_type); txt = b ? b.label : 'jalur hilang'; bad = !b; break; }
      case 'next': txt = 'langsung lanjut'; break;
      case 'case': { const c = from && (from.conds || []).find((x) => x.id === e.match_value); txt = c ? (from.type === 'random' ? branchesOf(from).find((x) => x.key === 'case:' + c.id).label : caseLabel(c)) : 'kasus hilang'; bad = !c; break; }
      case 'any': txt = 'selalu'; break;
      case 'option': { const o = from && from.options.find((x) => x.value === e.match_value); txt = o ? '● ' + o.label : 'pilihan hilang'; bad = !o; break; }
      case 'equals': txt = '= ' + short(e.match_value); bad = !e.match_value; break;
      case 'contains': txt = 'mengandung ' + short(e.match_value, 18); bad = !e.match_value; break;
      case 'starts_with': txt = 'diawali ' + short(e.match_value, 18); bad = !e.match_value; break;
      default: txt = '/' + short(e.match_value, 18) + '/'; bad = !e.match_value;
    }
    return { txt: pre + txt, bad };
  }
  function bez(e, k, total) {
    const a = byId(e.from), b = byId(e.to);
    if (!a || !b) return null;
    const p0 = portOut(a, edgeKey(e)), p3 = portIn(b);
    const dx = Math.max(70, Math.abs(p3.x - p0.x) * 0.5);
    const oy = (k - (total - 1) / 2) * 18;
    const c1 = { x: p0.x + dx, y: p0.y + oy * 2 }, c2 = { x: p3.x - dx, y: p3.y + oy * 2 };
    return {
      d: `M${p0.x},${p0.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${p3.x},${p3.y}`,
      mx: (p0.x + 3 * c1.x + 3 * c2.x + p3.x) / 8, my: (p0.y + 3 * c1.y + 3 * c2.y + p3.y) / 8,
    };
  }
  const edgeEls = new Map();
  function layoutEdge(e) {
    const refs = edgeEls.get(e.id);
    if (!refs) return;
    const same = edges.filter((x) => x.from === e.from && x.to === e.to);
    const g = bez(e, same.indexOf(e), same.length);
    if (!g) return;
    refs.vis.setAttribute('d', g.d); refs.hit.setAttribute('d', g.d);
    refs.label.style.left = g.mx + 'px'; refs.label.style.top = g.my + 'px';
    const L = edgeLabel(e);
    refs.label.textContent = L.txt;
    refs.g.classList.toggle('bad', L.bad); refs.label.classList.toggle('bad', L.bad);
    const on = sel && sel.kind === 'edge' && sel.id === e.id;
    refs.g.classList.toggle('sel', on); refs.label.classList.toggle('sel', on);
  }
  function drawEdges() {
    const alive = new Set(edges.map((e) => e.id));
    for (const [id, refs] of edgeEls) {
      if (!alive.has(id)) { refs.g.remove(); refs.label.remove(); edgeEls.delete(id); }
    }
    edges.forEach((e) => {
      if (!edgeEls.has(e.id)) {
        const NS = 'http://www.w3.org/2000/svg';
        const g = document.createElementNS(NS, 'g'); g.setAttribute('class', 'be'); g.dataset.id = e.id;
        const vis = document.createElementNS(NS, 'path'); vis.setAttribute('class', 'be-vis'); vis.setAttribute('marker-end', 'url(#arr)');
        const hit = document.createElementNS(NS, 'path'); hit.setAttribute('class', 'be-hit');
        g.appendChild(vis); g.appendChild(hit); svg.appendChild(g);
        const label = document.createElement('div'); label.className = 'be-label'; label.dataset.id = e.id; label.dataset.edge = '1'; labelsEl.appendChild(label);
        edgeEls.set(e.id, { g, vis, hit, label });
      }
      layoutEdge(e);
    });
  }
  const layoutEdgesOf = (nodeId) => edges.filter((e) => e.from === nodeId || e.to === nodeId).forEach(layoutEdge);
  svg.innerHTML = '<defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#9db3aa"/></marker></defs>';

  // ---------- pilih / panel ----------
  // sel.kind 'multi' = beberapa kotak: { kind: 'multi', ids: Set }
  const isSel = (id) => !!sel && ((sel.kind === 'node' && sel.id === id) || (sel.kind === 'multi' && sel.ids.has(id)));
  const selIds = () => (!sel ? [] : sel.kind === 'node' ? [sel.id] : sel.kind === 'multi' ? [...sel.ids] : []);
  function selectMany(ids) {
    ids = [...new Set(ids)].filter(byId);
    if (!ids.length) return select(null);
    if (ids.length === 1) return select({ kind: 'node', id: ids[0] });
    select({ kind: 'multi', ids: new Set(ids) });
  }
  function select(s, open) {
    sel = s;
    nodesEl.querySelectorAll('.bn').forEach((el) => el.classList.toggle('sel', isSel(el.dataset.id)));
    edges.forEach(layoutEdge);
    if (s && (open || window.innerWidth > 900)) setSideTab('props');
    else renderSide();
    if (s && open && window.innerWidth <= 900) $('side').classList.add('open');
  }
  function openSheet(tab) {
    setSideTab(tab);
    if (window.innerWidth <= 900) $('side').classList.add('open');
  }
  $('btnSim').onclick = () => openSheet('sim');
  $('sideClose').onclick = () => { $('side').classList.remove('open'); };
  let sideTab = 'props';
  function setSideTab(t) {
    sideTab = t;
    document.querySelectorAll('.bt-side-tabs [data-side]').forEach((b) => b.classList.toggle('on', b.dataset.side === t));
    renderSide();
  }
  document.querySelectorAll('.bt-side-tabs [data-side]').forEach((b) => { b.onclick = () => setSideTab(b.dataset.side); });

  const field = (label, html, hint) => `<div class="field"><label>${label}</label>${html}${hint ? `<div class="hint">${hint}</div>` : ''}</div>`;
  const chips = (into = 'body') => {
    const v = flowVars(); const extra = nodes.some((n) => n.type === 'save') ? ['no_tiket'] : [];
    const tk = nodes.some((n) => n.type === 'lookup') ? ['status_tiket', 'catatan_tiket'] : [];
    return `<div class="bt-chips" data-into="${into}">` + v.map((x) => `<button type="button" class="own" data-var="${x}">{{${x}}}</button>`).join('') + SYS_VARS.concat(extra, tk).map((x) => `<button type="button" data-var="${x}">{{${x}}}</button>`).join('') + '</div>';
  };

  function renderSide() {
    const body = $('sideBody');
    if (sideTab === 'sim') { renderSim(); return; }
    if (sideTab === 'chat') { renderChat(); return; }
    if (!sel) {
      body.innerHTML = `<div class="bt-help"><b>Cara memakai kanvas</b><br>• Tambah kotak lewat tombol di atas kanvas.<br>• Tarik <b>titik kanan</b> sebuah kotak ke kotak tujuan untuk membuat aturan.<br>• Klik kotak atau tulisan di garis untuk mengubahnya.<br>• Geser latar untuk menggeser, <b>Ctrl + scroll</b> atau dua jari untuk zoom.<br>• <b>Shift + geser latar</b> memilih banyak kotak. Ctrl+C / Ctrl+V menyalin, Ctrl+Z membatalkan.<br>• Lepas garis di tempat kosong untuk langsung menambah kotak berikutnya.</div>
        <div class="bt-help"><b>Urutan pencocokan pesan pelanggan</b><br>1) Kata kunci global → 2) aturan di kotak tahap saat ini → 3) bila tidak ada yang cocok: ulangi menu / jawab AI / serahkan ke CS sesuai tab Pengaturan.</div>`;
      return;
    }
    if (sel.kind === 'multi') return renderMultiPanel();
    if (sel.kind === 'node') return renderNodePanel(byId(sel.id));
    return renderEdgePanel(edgeById(sel.id));
  }

  const sel2 = (attrs, opts, cur) => `<select class="input" ${attrs}>${opts.map((o) => `<option value="${o[0]}" ${cur === o[0] ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select>`;
  function condRow(n, c, i) {
    const f = n.type === 'if' ? c.field : n.switch_field;
    let h = `<div class="cond-row" data-i="${i}"><div class="cr-top">`;
    if (n.type === 'if') h += sel2('data-c="field"', fieldOpts(c.field), c.field);
    else h += `<input class="input" data-c="label" maxlength="60" value="${esc(c.label)}" placeholder="Nama jalur (opsional)">`;
    h += `<button class="btn btn-light btn-icon btn-sm" data-c-del="${i}" aria-label="Hapus"><i data-lucide="x"></i></button></div>`;
    h += `<div class="cr-top">${sel2('data-c="operator"', opsFor(f), c.operator)}`;
    if (!noValue(c.operator)) h += `<input class="input" data-c="value" maxlength="255" value="${esc(c.value)}" placeholder="${esc(valPh(f, c.operator))}"${f === 'label' ? ' list="dlLabels"' : ''}>`;
    h += '</div>';
    if (n.type === 'switch') h += `<div class="cr-mv"><button class="btn btn-light btn-sm" data-c-up="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Naikkan"><i data-lucide="arrow-up"></i></button><button class="btn btn-light btn-sm" data-c-down="${i}" ${i === n.conds.length - 1 ? 'disabled' : ''} aria-label="Turunkan"><i data-lucide="arrow-down"></i></button></div>`;
    return h + '</div>';
  }
  function branchPanel(n) {
    let h = '';
    if (n.type === 'if') {
      h += '<div class="bt-help"><b>IF</b> memeriksa pesan pelanggan lalu membelokkan alur ke jalur <b>Ya</b> atau <b>Tidak</b>. Tarik titik di sisi kanan tiap jalur ke kotak tujuan.</div>';
      h += `<div class="field"><label>Kondisi (${n.conds.length}/5)</label>${n.conds.map((c, i) => condRow(n, c, i)).join('')}${n.conds.length < 5 ? '<button class="btn btn-light btn-sm" id="cAdd" type="button"><i data-lucide="plus"></i><span>Tambah kondisi</span></button>' : ''}</div>`;
      if (n.conds.length > 1) h += field('Gabungkan kondisi', sel2('data-f="cond_join"', [['and', 'DAN: semua kondisi harus terpenuhi'], ['or', 'ATAU: salah satu sudah cukup']], n.cond_join));
    } else {
      h += '<div class="bt-help"><b>Switch</b> cocok untuk menu bernomor. Misalnya pesan sebelumnya menampilkan menu 1 sampai 9: buat kasus "1" sampai "9", lalu tarik tiap kasus ke jalur masing-masing. <b>Lainnya</b> menangkap pesan yang tidak cocok kasus mana pun. Kasus diperiksa dari atas, yang pertama cocok dipakai.</div>';
      h += field('Yang diperiksa', sel2('data-f="switch_field"', fieldOpts(n.switch_field), n.switch_field));
      h += `<div class="field"><label>Kasus (${n.conds.length}/30)</label>${n.conds.map((c, i) => condRow(n, c, i)).join('')}${n.conds.length < 30 ? '<button class="btn btn-light btn-sm" id="cAdd" type="button"><i data-lucide="plus"></i><span>Tambah kasus</span></button>' : ''}</div>`;
      h += '<div class="field"><label>Isi cepat kasus angka</label><div class="row" style="flex-wrap:nowrap"><input class="input" id="cNumN" type="number" min="1" max="30" value="9" style="max-width:90px"><button class="btn btn-light btn-sm" id="cNums" type="button">Buat kasus 1 sampai N</button></div><div class="hint">Menambah kasus angka yang belum ada. Pisahkan beberapa nilai dengan <b>|</b> di kolom nilai, mis. <code>1 | satu</code>.</div></div>';
    }
    return h;
  }
  const timeoutField = (n) => field('Tindak lanjut bila tidak dibalas (menit)', `<input class="input" type="number" min="0" max="1440" data-f="timeout_minutes" value="${Number(n.timeout_minutes) || 0}">`, '0 = tidak dipakai. Bila diisi, muncul jalur <b>Tidak dibalas</b> di kotak ini, mis. untuk mengingatkan pelanggan.');
  function extraPanel(n) {
    const inp = (f, max, ph) => `<input class="input" data-f="${f}" maxlength="${max}" placeholder="${esc(ph)}" value="${esc(n[f])}">`;
    switch (n.type) {
      case 'ask': return field('Pertanyaan', `<textarea class="input" data-f="body" maxlength="4000" placeholder="Alamat lengkapnya di mana?">${esc(n.body)}</textarea>${chips()}`)
        + field('Jenis jawaban', sel2('data-f="input_type"', [['text', 'Teks bebas'], ['number', 'Angka'], ['phone', 'Nomor HP'], ['email', 'Email'], ['date', 'Tanggal (31/12/2026)'], ['media', 'Foto atau berkas']], n.input_type))
        + field('Simpan jawaban sebagai', inp('var_name', 40, 'alamat'), 'Huruf kecil dan garis bawah. Dipakai di pesan lain sebagai <code>{{alamat}}</code> dan tersimpan di menu Kontak.')
        + field('Pesan bila jawaban salah (opsional)', `<textarea class="input" data-f="error_text" maxlength="500" style="min-height:60px" placeholder="Kosong = pesan bawaan sesuai jenis jawaban">${esc(n.error_text)}</textarea>`)
        + field('Batas jawaban salah', `<input class="input" type="number" min="0" max="10" data-f="max_try" value="${Number(n.max_try)}">`, '0 = tanpa batas. Setelah batas tercapai, alur masuk jalur <b>Gagal terus</b>, atau ke CS bila jalur itu kosong.')
        + timeoutField(n);
      case 'hours': {
        const rows = [1, 2, 3, 4, 5, 6, 0].map((d) => {
          const list = (n.hours || []).map((x, i) => ({ ...x, i })).filter((x) => x.day === d);
          return `<div class="hr-row"><label class="check"><input type="checkbox" data-h-day="${d}" ${list.length ? 'checked' : ''}><span>${HARI[d]}</span></label><div class="hr-t">${list.map((x) => `<div><input class="input" inputmode="numeric" maxlength="5" placeholder="08:00" aria-label="Jam buka" data-h="open" data-i="${x.i}" value="${x.open}"><span>-</span><input class="input" inputmode="numeric" maxlength="5" placeholder="17:00" aria-label="Jam tutup" data-h="close" data-i="${x.i}" value="${x.close}"></div>`).join('') || '<span class="small muted">Tutup</span>'}</div>${list.length === 1 ? `<button class="btn btn-light btn-icon btn-sm" data-h-add="${d}" title="Tambah jam kedua" aria-label="Tambah jam kedua"><i data-lucide="plus"></i></button>` : list.length > 1 ? `<button class="btn btn-light btn-icon btn-sm" data-h-del="${list[1].i}" title="Hapus jam kedua" aria-label="Hapus jam kedua"><i data-lucide="x"></i></button>` : ''}</div>`;
        }).join('');
        return `<div class="bt-help">Jalur <b>Buka</b> dipakai pada jam di bawah, selain itu jalur <b>Tutup</b>. Jam yang melewati tengah malam boleh, mis. 20:00 - 02:00.</div><div class="field"><label>Jam buka</label>${rows}</div>
          <div class="field"><label>Hari libur</label><div class="row" style="flex-wrap:nowrap"><input class="input" type="date" id="hoDate"><button class="btn btn-light btn-sm" id="hoAdd" type="button">Tambah</button></div><div class="bt-chips">${(n.holidays || []).map((d) => `<button type="button" data-ho="${d}">${d} ✕</button>`).join('')}</div></div>`;
      }
      case 'delay': return field('Lama jeda (detik)', `<input class="input" type="number" min="1" max="60" data-f="delay_seconds" value="${Number(n.delay_seconds) || 3}">`, '1 sampai 60 detik, ditambah jeda kirim device. Berguna di antara dua pesan.');
      case 'set': return field('Nama data', inp('var_name', 40, 'paket')) + field('Nilai', `<input class="input" data-f="var_value" maxlength="1000" placeholder="Pro" value="${esc(n.var_value)}">${chips('var_value')}`, 'Tersimpan di data pelanggan (menu Kontak). Kosong = hapus datanya.');
      case 'label': return field('Tindakan', sel2('data-f="label_op"', [['add', 'Pasang label'], ['remove', 'Lepas label']], n.label_op)) + field('Nama label', `<input class="input" data-f="label_name" maxlength="40" list="dlLabels" placeholder="Calon pembeli" value="${esc(n.label_name)}">`, 'Label baru dibuat otomatis. Label bisa dipakai sebagai tujuan Broadcast dan sebagai syarat di IF.');
      case 'random': return `<div class="bt-help">Cocok untuk membandingkan dua versi pesan. Bobot 50 dan 50 berarti dibagi rata.</div><div class="field"><label>Jalur (${n.conds.length}/5)</label>${n.conds.map((c, i) => `<div class="cond-row" data-i="${i}"><div class="cr-top"><input class="input" data-c="label" maxlength="60" placeholder="Nama jalur" value="${esc(c.label)}"><input class="input" data-c="value" type="number" min="0" max="100" style="max-width:80px" aria-label="Bobot" value="${esc(c.value)}"><button class="btn btn-light btn-icon btn-sm" data-c-del="${i}" ${n.conds.length <= 2 ? 'disabled' : ''} aria-label="Hapus"><i data-lucide="x"></i></button></div></div>`).join('')}${n.conds.length < 5 ? '<button class="btn btn-light btn-sm" id="cAdd" type="button"><i data-lucide="plus"></i><span>Tambah jalur</span></button>' : ''}</div>`;
      case 'save': return field('Nama form', inp('form_name', 60, 'Pesanan'), 'Isian dikelompokkan dengan nama ini di menu <a href="/forms" target="_blank" style="text-decoration:underline">Data Masuk</a>.') + field('Data yang disimpan', `<input class="input" data-f="var_value" maxlength="1000" placeholder="produk, jumlah, alamat" value="${esc(n.var_value)}"><div class="bt-chips" data-list="1">${flowVars().map((x) => `<button type="button" class="own" data-var="${x}">${x}</button>`).join('')}</div>`, 'Pisahkan dengan koma. Kosong = semua data pelanggan. Setelah tersimpan, <code>{{no_tiket}}</code> bisa dipakai di pesan berikutnya.');
      case 'lookup': return field('Nomor tiket diambil dari', sel2('data-f="var_name"', [['', 'Pesan terakhir pelanggan']].concat([...new Set(flowVars().concat(n.var_name ? [n.var_name] : []))].map((x) => [x, '{{' + x + '}}'])), n.var_name || ''), 'Di jalur <b>Ditemukan</b>, pakai <code>{{status_tiket}}</code> dan <code>{{catatan_tiket}}</code>. Status diubah tim Anda di menu Data Masuk.');
      case 'end': return field('Pesan penutup (opsional)', `<textarea class="input" data-f="body" maxlength="4000">${esc(n.body)}</textarea>${chips()}`);
      case 'note': return field('Isi catatan', `<textarea class="input" data-f="body" maxlength="4000" style="min-height:140px">${esc(n.body)}</textarea>`, 'Hanya terlihat di kanvas, tidak pernah dikirim ke pelanggan.') + field('Warna', sel2('data-f="color"', [['yellow', 'Kuning'], ['green', 'Hijau'], ['blue', 'Biru'], ['pink', 'Merah muda'], ['gray', 'Abu-abu']], n.color));
      default: return '';
    }
  }
  function renderMultiPanel() {
    $('sideBody').innerHTML = `<div class="side-title"><h3>${sel.ids.size} kotak dipilih</h3></div><div class="bt-help">Geser salah satu untuk memindahkan semuanya. <b>Shift + klik</b> menambah atau melepas pilihan.</div>
      <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn btn-light btn-sm" data-act="copy" type="button"><i data-lucide="clipboard-copy"></i><span>Salin</span></button><button class="btn btn-light btn-sm" data-act="dup" type="button"><i data-lucide="copy"></i><span>Duplikat</span></button><button class="btn btn-light btn-sm" data-act="left" type="button"><i data-lucide="align-start-vertical"></i><span>Rata kiri</span></button><button class="btn btn-light btn-sm" data-act="top" type="button"><i data-lucide="align-start-horizontal"></i><span>Rata atas</span></button><button class="btn btn-danger btn-sm" data-act="del" type="button"><i data-lucide="trash-2"></i><span>Hapus</span></button></div>`;
    UI.icons();
  }
  function renderNodePanel(n) {
    if (!n) { sel = null; return renderSide(); }
    const t = TYPES[n.type];
    let h = `<div class="side-title t-${n.type}"><span class="bn-ic"><i data-lucide="${t.icon}"></i></span><h3>${t.label}</h3></div>`;
    h += field('Nama kotak', `<input class="input" data-f="name" maxlength="80" value="${esc(n.name)}" placeholder="${esc(t.label)}">`);
    if (n.type === 'start') h += '<div class="bt-help">Setiap percakapan baru (atau yang sudah lama diam) dimulai dari sini. Sambungkan ke pesan pertama, biasanya menu utama.</div>';
    if (n.type === 'global') h += '<div class="bt-help">Aturan di kotak ini dicek <b>lebih dulu</b> di tahap mana pun, cocok untuk kata seperti "menu", "0", atau "admin". Gunakan syarat: sama persis, mengandung, diawali, atau regex.</div>';
    h += extraPanel(n);
    if (n.type === 'message') {
      h += field('Jenis pesan', `<select class="input" data-f="msg_type">${[['text', 'Teks'], ['image', 'Gambar + keterangan'], ['video', 'Video + keterangan'], ['document', 'Dokumen (PDF, Word, Excel)'], ['audio', 'Audio'], ['buttons', 'Tombol (maks. 3)'], ['list', 'Daftar pilihan (maks. 10)']].map((o) => `<option value="${o[0]}" ${n.msg_type === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select>`);
      if (MEDIA[n.msg_type]) {
        const M = MEDIA[n.msg_type];
        h += `<div class="field"><label>${M[0]}</label>${n.media_url ? (n.msg_type === 'image' ? `<img class="img-prev" src="${esc(n.media_url)}" alt="">` : `<div class="small" style="margin-bottom:6px;overflow-wrap:anywhere">📎 ${esc(n.media_filename || n.media_url)}</div>`) : ''}
          <div class="row" style="flex-wrap:nowrap"><input type="file" id="imgFile" accept="${M[1]}" class="hidden"><button class="btn btn-light btn-sm" id="imgBtn" type="button">${n.media_url ? 'Ganti berkas' : 'Unggah berkas'}</button></div></div>`;
      }
      if (n.msg_type !== 'audio') h += field(MEDIA[n.msg_type] ? 'Keterangan (opsional)' : 'Isi pesan', `<textarea class="input" data-f="body" maxlength="4000">${esc(n.body)}</textarea>${chips()}`);
      if (n.msg_type === 'buttons' || n.msg_type === 'list') {
        h += field('Catatan kecil di bawah pesan (opsional)', `<input class="input" data-f="footer" maxlength="60" value="${esc(n.footer)}">`);
        if (n.msg_type === 'list') h += field('Teks tombol pembuka daftar', `<input class="input" data-f="list_button_text" maxlength="20" value="${esc(n.list_button_text)}" placeholder="Lihat pilihan">`);
        const max = n.msg_type === 'buttons' ? 3 : 10;
        h += `<div class="field"><label>${n.msg_type === 'buttons' ? 'Tombol' : 'Baris pilihan'} (${n.options.length}/${max})</label><div id="optList">`;
        n.options.forEach((o, i) => {
          h += `<div class="opt-row" data-i="${i}"><input class="input" data-o="label" maxlength="${n.msg_type === 'buttons' ? 20 : 24}" value="${esc(o.label)}" placeholder="Teks">${n.msg_type === 'list' ? `<input class="input d" data-o="description" maxlength="72" value="${esc(o.description)}" placeholder="Deskripsi (opsional)">` : ''}<button class="btn btn-light btn-icon btn-sm" data-o-del="${i}" aria-label="Hapus"><i data-lucide="x"></i></button></div>`;
        });
        h += `</div>${n.options.length < max ? '<button class="btn btn-light btn-sm" id="optAdd" type="button"><i data-lucide="plus"></i><span>Tambah</span></button>' : ''}
          <div class="hint" style="margin-top:6px">Jika tombol asli tidak tampil di ponsel penerima, pilihan dikirim sebagai teks bernomor dan tetap dikenali.</div></div>`;
      }
      h += field('Simpan balasan ke data (opsional)', `<input class="input" data-f="var_name" maxlength="40" placeholder="pilihan_menu" value="${esc(n.var_name)}">`, 'Balasan atau pilihan pelanggan disimpan dan bisa dipakai sebagai <code>{{nama_data}}</code>.');
      h += timeoutField(n);
    }
    if (n.type === 'ai') {
      h += field('Pesan pembuka (opsional)', `<textarea class="input" data-f="body" maxlength="4000">${esc(n.body)}</textarea>${chips()}`);
      h += '<div class="bt-help">Selama pelanggan berada di sini, <b>AI menjawab setiap pesan</b>. Buat aturan keluar (garis dari kotak ini) misalnya kata "menu" ke menu utama. <b>Model dan API key</b> diatur di tab <a href="#" data-goto="ai" style="text-decoration:underline">Model AI</a>, sedangkan instruksi dan knowledge diatur di bawah ini, terpisah untuk tiap kotak AI.</div>';
      h += field('Instruksi AI (opsional)', `<textarea class="input" data-f="ai_instructions" maxlength="4000" style="min-height:90px" placeholder="Contoh: Selalu panggil pelanggan &quot;Kak&quot;. Jangan menjanjikan diskon. Tawarkan paket Pro bila pelanggan bertanya soal fitur.">${esc(n.ai_instructions)}</textarea>`);
      h += field('Knowledge: informasi yang boleh dijawab AI', `<textarea class="input" data-f="ai_knowledge" maxlength="30000" style="min-height:200px" placeholder="Tempel FAQ, daftar harga, jam buka, alamat, cara pemesanan, kebijakan refund, dan sebagainya.">${esc(n.ai_knowledge)}</textarea>`, `<span id="kCount">${(n.ai_knowledge || '').length.toLocaleString('id-ID')}</span> / 30.000 karakter. AI hanya menjawab dari isi ini dan data spreadsheet, selebihnya diserahkan ke CS.`);
      h += field('Sumber data spreadsheet (opsional)', `<select class="input" data-f="ai_source_id"><option value="">Tidak dipakai</option>${(D.sources || []).map((x) => `<option value="${esc(x.id)}" ${n.ai_source_id === x.id ? 'selected' : ''}>${esc(x.name)}${x.sheet_title ? ' · ' + esc(x.sheet_title) : ''}</option>`).join('')}</select>`, 'AI membaca spreadsheet ini setiap ada pertanyaan, jadi harga dan stok selalu terbaru. <a href="/sumber-data" style="text-decoration:underline">Kelola sumber data</a>');
      h += field('Memori percakapan', `<select class="input" data-f="ai_history">${[4, 8, 12, 16].map((k) => `<option value="${k}" ${Number(n.ai_history) === k ? 'selected' : ''}>${k} pesan terakhir</option>`).join('')}</select>`, 'Makin banyak, makin paham konteks, tetapi biaya AI naik.');
      h += `<div class="field"><label class="check" style="align-items:flex-start;gap:9px"><input type="checkbox" data-f="is_fallback" ${n.is_fallback ? 'checked' : ''} style="margin-top:3px"><span><b>Penjawab cadangan</b><span class="hint" style="display:block">Kotak ini menjawab pesan yang tidak cocok dengan aturan mana pun, bila Pengaturan → <i>Jika tidak ada aturan yang cocok</i> dipilih "Jawab dengan AI". Hanya satu kotak AI yang bisa menjadi penjawab cadangan.</span></span></label></div>`;
    }
    if (n.type === 'handoff') {
      h += field('Pesan ke pelanggan (opsional)', `<textarea class="input" data-f="body" maxlength="4000" placeholder="Kosong = memakai pesan bawaan di Pengaturan">${esc(n.body)}</textarea>${chips()}`);
      h += '<div class="bt-help">Bot berhenti membalas pelanggan ini. Percakapan muncul di menu <b>Chat</b> dengan tanda "Butuh CS" dan semua CS diberi tahu.</div>';
    }
    if (n.type === 'webhook') {
      h += field('URL webhook (POST)', `<input class="input" data-f="webhook_url" maxlength="500" value="${esc(n.webhook_url)}" placeholder="https://n8n.anda.com/webhook/...">`, 'Dipanggil dengan data pelanggan (nomor, nama, pesan). Bila membalas JSON <code>{"reply": "teks"}</code>, teksnya dikirim ke pelanggan. Tambahkan <code>"vars": {"nama_data": "nilai"}</code> untuk menyimpan data pelanggan. Lalu alur lanjut ke kotak berikutnya.');
    }
    if (n.type === 'if' || n.type === 'switch') h += branchPanel(n);
    if (hasOut(n) || isBranch(n)) {
      const list = edgesFrom(n.id);
      h += `<div class="field"><label>Aturan keluar ${list.length > 1 ? '(urut prioritas)' : ''}</label>`;
      if (!list.length) h += `<div class="hint">${n.type === 'message' ? 'Belum ada. Tarik titik kanan kotak ini ke kotak lain. Tanpa aturan keluar, percakapan selesai setelah pesan ini terkirim.' : 'Belum ada aturan keluar.'}</div>`;
      else {
        h += '<div class="rule-list">' + list.map((e) => { const L = edgeLabel(e); const to = byId(e.to); return `<div class="rule-item" data-edge="${e.id}"><b>${esc(L.txt)}</b><span class="to">→ ${esc(to ? nodeName(to) : '?')}</span></div>`; }).join('') + '</div>';
      }
      h += '</div>';
    }
    if (n.type !== 'start') h += `<div class="row" style="margin-top:6px"><button class="btn btn-light btn-sm" id="nDup" type="button"><i data-lucide="copy"></i><span>Duplikat</span></button>${hasIn(n) ? '<button class="btn btn-light btn-sm" id="nTest" type="button"><i data-lucide="play"></i><span>Uji dari sini</span></button>' : ''}<button class="btn btn-danger btn-sm" id="nDel" type="button"><i data-lucide="trash-2"></i><span>Hapus</span></button></div>`;
    h += `<datalist id="dlLabels">${labelNames().map((x) => `<option value="${esc(x)}">`).join('')}</datalist>`;
    const body = $('sideBody');
    body.innerHTML = h;
    UI.icons();
  }

  const MATCH_LABEL = { next: 'Langsung lanjut (tanpa menunggu balasan)', any: 'Selalu (apa pun pesannya)', option: 'Pelanggan memilih tombol/pilihan', equals: 'Sama persis dengan', contains: 'Mengandung kata', starts_with: 'Diawali dengan', regex: 'Pola regex (lanjutan)' };
  function matchTypesFor(from) {
    if (from.type === 'global') return ['equals', 'contains', 'starts_with', 'regex'];
    if (isPass(from)) return ['any'];
    const base = ['any', 'equals', 'contains', 'starts_with', 'regex'].concat(from.type === 'message' ? ['next'] : []);
    return from.type === 'message' && from.options.length ? ['option'].concat(base) : base;
  }
  function renderEdgePanel(e) {
    if (!e) { sel = null; return renderSide(); }
    const from = byId(e.from), to = byId(e.to);
    if (isBranch(from) || edgeKey(e) || isPass(from)) {
      const L = edgeLabel(e);
      $('sideBody').innerHTML = `<div class="side-title"><h3>Jalur "${esc(L.txt)}"</h3></div><div class="bt-help"><b>${esc(nodeName(from))}</b> → <b>${esc(nodeName(to))}</b><br>Tiap jalur hanya punya satu tujuan: tarik lagi dari titiknya untuk menggantinya.</div><div class="row"><button class="btn btn-light btn-sm" id="eFrom" type="button">Buka kotak asal</button><button class="btn btn-danger btn-sm" id="eDel" type="button"><i data-lucide="trash-2"></i><span>Hapus jalur</span></button></div>`;
      UI.icons(); return;
    }
    const types = matchTypesFor(from);
    if (!types.includes(e.match_type)) e.match_type = types[0];
    let h = `<div class="side-title"><h3>Aturan</h3></div>
      <div class="bt-help"><b>${esc(nodeName(from))}</b> → <b>${esc(nodeName(to))}</b></div>`;
    h += field('Jalankan bila', `<select class="input" data-e="match_type">${types.map((t) => `<option value="${t}" ${e.match_type === t ? 'selected' : ''}>${MATCH_LABEL[t]}</option>`).join('')}</select>`);
    if (e.match_type === 'option') {
      if (!e.match_value || !from.options.some((o) => o.value === e.match_value)) e.match_value = from.options[0] ? from.options[0].value : '';
      h += field('Pilihan', `<select class="input" data-e="match_value">${from.options.map((o) => `<option value="${esc(o.value)}" ${e.match_value === o.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`);
    } else if (e.match_type !== 'any') {
      h += field(e.match_type === 'regex' ? 'Pola regex' : 'Kata yang dicocokkan', `<input class="input" data-e="match_value" maxlength="500" value="${esc(e.match_value)}" placeholder="${e.match_type === 'regex' ? '^(harga|biaya)' : 'harga | biaya | tarif'}">`,
        e.match_type === 'regex' ? 'Tidak membedakan huruf besar/kecil.' : 'Tidak membedakan huruf besar/kecil. Pisahkan beberapa kata dengan tanda <b>|</b>.');
    } else {
      h += '<div class="bt-help">Aturan ini cocok untuk pesan apa pun. Letakkan paling bawah sebagai "selain itu".</div>';
    }
    const sibs = edgesFrom(e.from);
    if (sibs.length > 1) {
      const i = sibs.indexOf(e);
      h += `<div class="field"><label>Prioritas: ${i + 1} dari ${sibs.length}</label><div class="row"><button class="btn btn-light btn-sm" id="eUp" ${i === 0 ? 'disabled' : ''}><i data-lucide="arrow-up"></i><span>Naikkan</span></button><button class="btn btn-light btn-sm" id="eDown" ${i === sibs.length - 1 ? 'disabled' : ''}><i data-lucide="arrow-down"></i><span>Turunkan</span></button></div><div class="hint">Aturan yang lebih atas dicek lebih dulu.</div></div>`;
    }
    h += '<div class="row"><button class="btn btn-light btn-sm" id="eFrom" type="button">Buka kotak asal</button><button class="btn btn-danger btn-sm" id="eDel" type="button"><i data-lucide="trash-2"></i><span>Hapus aturan</span></button></div>';
    $('sideBody').innerHTML = h;
    UI.icons();
  }

  // delegasi event pada panel
  const side = $('sideBody');
  side.addEventListener('input', (ev) => {
    const t = ev.target;
    if (t.tagName === 'SELECT') return; // dropdown ditangani oleh event change
    if (sel && sel.kind === 'node') {
      const n = byId(sel.id); if (!n) return;
      if (t.dataset.f) { if (t.dataset.f === 'var_name') t.value = t.value.toLowerCase().replace(/[^a-z0-9_ ]/g, '').replace(/ /g, '_'); n[t.dataset.f] = t.type === 'number' ? Number(t.value) || 0 : t.value; refreshNode(n); if (t.dataset.f === 'ai_knowledge' && $('kCount')) $('kCount').textContent = t.value.length.toLocaleString('id-ID'); markDirty(); return; }
      const crow = t.closest('.cond-row');
      if (crow && t.dataset.c && n.conds[Number(crow.dataset.i)]) { n.conds[Number(crow.dataset.i)][t.dataset.c] = t.value; refreshNode(n); markDirty(); return; }
      const row = t.closest('.opt-row');
      if (row && t.dataset.o) { n.options[Number(row.dataset.i)][t.dataset.o] = t.value; refreshNode(n); edges.filter((e) => e.from === n.id).forEach(layoutEdge); markDirty(); }
    } else if (sel && sel.kind === 'edge') {
      const e = edgeById(sel.id); if (!e) return;
      if (t.dataset.e === 'match_value' && t.tagName === 'INPUT') { e.match_value = t.value; layoutEdge(e); markDirty(); }
    }
  });
  side.addEventListener('change', (ev) => {
    const t = ev.target;
    if (sel && sel.kind === 'node') {
      const n = byId(sel.id); if (!n) return;
      const crow = t.closest('.cond-row');
      if (crow && t.dataset.c && n.conds[Number(crow.dataset.i)]) {
        const c = n.conds[Number(crow.dataset.i)];
        c[t.dataset.c] = t.value;
        if (t.dataset.c === 'field') { c.operator = opsFor(c.field)[0][0]; c.value = ''; }
        refreshNode(n); renderNodePanel(n); markDirty(); return;
      }
      if (t.dataset.f === 'switch_field') {
        n.switch_field = t.value;
        n.conds.forEach((c) => { c.field = t.value; if (!opsFor(t.value).some((o) => o[0] === c.operator)) { c.operator = opsFor(t.value)[0][0]; c.value = ''; } });
        refreshNode(n); renderNodePanel(n); markDirty(); return;
      }
      if (t.dataset.hDay !== undefined) {
        const d = Number(t.dataset.hDay); n.hours = (n.hours || []).filter((x) => x.day !== d);
        if (t.checked) { const ref = n.hours[0]; n.hours.push({ day: d, open: ref ? ref.open : '08:00', close: ref ? ref.close : '17:00' }); }
        refreshNode(n); renderNodePanel(n); markDirty(); return;
      }
      if (t.dataset.h) { // "8", "8.30", "0830" -> 08:30
        const h = n.hours[Number(t.dataset.i)]; const m = t.value.trim().match(/^(\d{1,2})(?:[:. ]?(\d{2}))?$/);
        if (m && Number(m[1]) < 24 && Number(m[2] || 0) < 60) { h[t.dataset.h] = m[1].padStart(2, '0') + ':' + (m[2] || '00'); refreshNode(n); markDirty(); } else UI.toast('Tulis jam seperti 08:00', 'err');
        t.value = h[t.dataset.h]; return;
      }
      if (t.dataset.f === 'var_name' && t.tagName === 'INPUT') {
        const old = t.value; n.var_name = varName(old); t.value = n.var_name;
        if (old && !n.var_name) UI.toast('Nama itu dipakai sistem, pilih nama lain', 'err');
        refreshNode(n); markDirty(); return;
      }
      if (t.dataset.f === 'timeout_minutes') { t.blur(); refreshNode(n); return; }
      if (t.dataset.f === 'color') { n.color = t.value; renderNode(n); markDirty(); return; }
      if (t.dataset.f === 'msg_type') changeMsgType(n, t.value);
      else if (t.dataset.f === 'is_fallback') {
        nodes.forEach((x) => { if (x !== n && x.is_fallback) { x.is_fallback = false; refreshNode(x); } });
        n.is_fallback = t.checked; refreshNode(n); markDirty();
      } else if (t.dataset.f === 'ai_history') { n.ai_history = Number(t.value); markDirty(); }
      else if (t.tagName === 'SELECT' && t.dataset.f) { n[t.dataset.f] = t.value; refreshNode(n); markDirty(); }
      if (t.id === 'imgFile') uploadImage(n, t.files[0]);
    } else if (sel && sel.kind === 'edge') {
      const e = edgeById(sel.id); if (!e) return;
      if (t.dataset.e === 'match_type') { e.match_type = t.value; if (t.value === 'any') e.match_value = ''; else if (t.value !== 'option') e.match_value = ''; layoutEdge(e); markDirty(); renderEdgePanel(e); }
      if (t.dataset.e === 'match_value' && t.tagName === 'SELECT') { e.match_value = t.value; layoutEdge(e); markDirty(); }
    }
  });
  side.addEventListener('click', async (ev) => {
    const t = ev.target;
    const ruleEl = t.closest('.rule-item');
    if (ruleEl) return select({ kind: 'edge', id: ruleEl.dataset.edge });
    const go = t.closest('[data-goto]');
    if (go) { ev.preventDefault(); return switchTab(go.dataset.goto); }
    const act = t.closest('[data-act]');
    if (act && sel && sel.kind === 'multi') {
      const k = act.dataset.act;
      if (k === 'copy') return copySel();
      if (k === 'dup') return pasteClip(clipOf(selIds()), 40);
      if (k === 'del') return deleteSelected();
      const list = selIds().map(byId); const m = Math.min(...list.map((x) => (k === 'left' ? x.x : x.y)));
      list.forEach((x) => { if (k === 'left') x.x = m; else x.y = m; renderNode(x); layoutEdgesOf(x.id); }); paintBadges(); markDirty(); return;
    }
    if (sel && sel.kind === 'node') {
      const n = byId(sel.id); if (!n) return;
      const v = t.closest('[data-var]');
      if (v) {
        const box = v.closest('.bt-chips');
        if (box.dataset.list) {
          const ta = side.querySelector('[data-f="var_value"]'); const l = ta.value.split(',').map((x) => x.trim()).filter(Boolean);
          const i = l.indexOf(v.dataset.var); if (i >= 0) l.splice(i, 1); else l.push(v.dataset.var);
          ta.value = l.join(', '); n.var_value = ta.value; refreshNode(n); markDirty(); return;
        }
        const f = box.dataset.into || 'body'; const ta = side.querySelector(`[data-f="${f}"]`); if (!ta) return;
        insertAtCursor(ta, `{{${v.dataset.var}}}`); n[f] = ta.value; refreshNode(n); markDirty(); return;
      }
      const ha = t.closest('[data-h-add]'), hd = t.closest('[data-h-del]'), ho = t.closest('[data-ho]');
      if (ha) { const f = n.hours.find((x) => x.day === Number(ha.dataset.hAdd)); n.hours.push({ day: f.day, open: '19:00', close: '21:00' }); refreshNode(n); renderNodePanel(n); markDirty(); return; }
      if (hd) { n.hours.splice(Number(hd.dataset.hDel), 1); refreshNode(n); renderNodePanel(n); markDirty(); return; }
      if (ho) { n.holidays = n.holidays.filter((d) => d !== ho.dataset.ho); refreshNode(n); renderNodePanel(n); markDirty(); return; }
      if (t.closest('#hoAdd')) { const d = $('hoDate').value; if (!d) return UI.toast('Pilih tanggal dulu', 'err'); n.holidays = [...new Set((n.holidays || []).concat(d))].sort(); refreshNode(n); renderNodePanel(n); markDirty(); return; }
      if (t.closest('#nTest')) return simFrom(n);
      if (n.type === 'if' || n.type === 'switch' || n.type === 'random') {
        const del = t.closest('[data-c-del]'), up = t.closest('[data-c-up]'), dn = t.closest('[data-c-down]');
        if (t.closest('#cAdd')) {
          const max = n.type === 'switch' ? 30 : 5;
          if (n.conds.length >= max) return;
          if (n.type === 'random') { n.conds.push({ id: uid(), field: 'pesan', operator: 'equals', value: '50', label: String.fromCharCode(65 + n.conds.length) }); refreshNode(n); renderNodePanel(n); markDirty(); return; }
          n.conds.push({ id: uid(), field: n.type === 'if' ? 'pesan' : n.switch_field, operator: opsFor(n.type === 'if' ? 'pesan' : n.switch_field)[0][0], value: '', label: '' });
          refreshNode(n); renderNodePanel(n); markDirty(); return;
        }
        if (del) {
          const c = n.conds[Number(del.dataset.cDel)]; if (!c) return;
          const dead = edges.filter((e) => e.from === n.id && e.match_type === 'case' && e.match_value === c.id);
          n.conds.splice(Number(del.dataset.cDel), 1);
          if (dead.length) { edges = edges.filter((e) => !dead.includes(e)); drawEdges(); UI.toast('Garis dari kasus itu ikut dihapus'); }
          refreshNode(n); renderNodePanel(n); markDirty(); return;
        }
        if (up || dn) {
          const i = Number((up || dn).dataset[up ? 'cUp' : 'cDown']), j = up ? i - 1 : i + 1;
          if (j < 0 || j >= n.conds.length) return;
          [n.conds[i], n.conds[j]] = [n.conds[j], n.conds[i]];
          refreshNode(n); renderNodePanel(n); markDirty(); return;
        }
        if (t.closest('#cNums')) {
          const N = Math.max(1, Math.min(30, Number($('cNumN').value) || 9));
          let add = 0;
          for (let k = 1; k <= N && n.conds.length < 30; k++) {
            if (n.conds.some((c) => c.operator === 'equals' && String(c.value).split('|').map((x) => x.trim()).includes(String(k)))) continue;
            n.conds.push({ id: uid(), field: n.switch_field, operator: 'equals', value: String(k), label: '' }); add++;
          }
          UI.toast(add ? `${add} kasus ditambahkan` : 'Semua angka itu sudah ada');
          if (add) { refreshNode(n); renderNodePanel(n); markDirty(); }
          return;
        }
      }
      if (t.closest('#optAdd')) {
        const max = n.msg_type === 'buttons' ? 3 : 10;
        if (n.options.length >= max) return;
        n.options.push({ label: n.msg_type === 'buttons' ? 'Tombol ' + (n.options.length + 1) : 'Pilihan ' + (n.options.length + 1), value: uniqueValue(n, 'opsi'), description: '' });
        refreshNode(n); renderNodePanel(n); markDirty(); return;
      }
      const del = t.closest('[data-o-del]');
      if (del) {
        const o = n.options[Number(del.dataset.oDel)];
        const dead = edges.filter((e) => e.from === n.id && e.match_type === 'option' && e.match_value === o.value);
        n.options.splice(Number(del.dataset.oDel), 1);
        if (dead.length) { edges = edges.filter((e) => !dead.includes(e)); drawEdges(); UI.toast(`${dead.length} aturan yang memakai pilihan itu ikut dihapus`); }
        refreshNode(n); renderNodePanel(n); markDirty(); return;
      }
      if (t.closest('#imgBtn')) return $('imgFile').click();
      if (t.closest('#nDup')) return duplicateNode(n);
      if (t.closest('#nDel')) return deleteSelected();
    } else if (sel && sel.kind === 'edge') {
      const e = edgeById(sel.id); if (!e) return;
      if (t.closest('#eDel')) return deleteSelected();
      if (t.closest('#eFrom')) return select({ kind: 'node', id: e.from });
      if (t.closest('#eUp') || t.closest('#eDown')) {
        const up = !!t.closest('#eUp');
        const sibs = edgesFrom(e.from); const i = sibs.indexOf(e); const j = up ? i - 1 : i + 1;
        if (j < 0 || j >= sibs.length) return;
        const a = edges.indexOf(sibs[i]), b = edges.indexOf(sibs[j]);
        [edges[a], edges[b]] = [edges[b], edges[a]];
        edges.forEach(layoutEdge); renderEdgePanel(e); markDirty();
      }
    }
  });
  function insertAtCursor(ta, text) {
    const s = ta.selectionStart || ta.value.length, e2 = ta.selectionEnd || ta.value.length;
    ta.value = ta.value.slice(0, s) + text + ta.value.slice(e2);
    ta.focus(); ta.selectionStart = ta.selectionEnd = s + text.length;
  }
  function uniqueValue(n, base) {
    let v = slug(base) || 'opsi', k = 2; const b = v;
    while (n.options.some((o) => o.value === v)) v = `${b}_${k++}`;
    return v;
  }
  function refreshNode(n) {
    const el = nodesEl.querySelector(`[data-id="${n.id}"]`);
    if (!el) return;
    const brs = el.querySelector('.bn-brs'); const want = branchesOf(n).length > 0;
    if (!!brs !== want) { el.innerHTML = nodeHtml(n); UI.icons(); paintStats(); }
    else {
      el.querySelector('.bn-title').textContent = nodeName(n);
      el.querySelector('.bn-body').innerHTML = previewHtml(n);
      if (brs) brs.innerHTML = branchRows(n);
    }
    // jalur "Tidak dibalas" dimatikan: garisnya ikut hilang
    const dead = edges.filter((e) => e.from === n.id && e.match_type === 'timeout' && !(Number(n.timeout_minutes) > 0));
    if (dead.length && document.activeElement && document.activeElement.dataset.f !== 'timeout_minutes') { edges = edges.filter((e) => !dead.includes(e)); drawEdges(); }
    layoutEdgesOf(n.id);
  }
  function changeMsgType(n, type) {
    const hasOpt = type === 'buttons' || type === 'list';
    const prev = n.msg_type;
    n.msg_type = type;
    if (prev !== type && (MEDIA[prev] || MEDIA[type])) { n.media_url = ''; n.media_filename = ''; }
    if (!hasOpt) {
      const dead = edges.filter((e) => e.from === n.id && e.match_type === 'option');
      n.options = [];
      if (dead.length) { edges = edges.filter((e) => !dead.includes(e)); drawEdges(); UI.toast(`${dead.length} aturan pilihan ikut dihapus`); }
    } else {
      if (!n.options.length) {
        n.options = type === 'buttons' ? [{ label: 'Ya', value: 'ya', description: '' }, { label: 'Tidak', value: 'tidak', description: '' }] : [{ label: 'Pilihan 1', value: 'pilihan_1', description: '' }, { label: 'Pilihan 2', value: 'pilihan_2', description: '' }];
      }
      if (type === 'buttons' && n.options.length > 3) {
        const cut = n.options.splice(3);
        const dead = edges.filter((e) => e.from === n.id && e.match_type === 'option' && cut.some((o) => o.value === e.match_value));
        if (dead.length) { edges = edges.filter((e) => !dead.includes(e)); drawEdges(); }
        UI.toast('Tombol dibatasi 3, sisanya dihapus');
      }
    }
    if (prev !== type) { refreshNode(n); renderNodePanel(n); markDirty(); }
  }
  async function uploadImage(n, file) {
    if (!file) return;
    if (file.size > 16 * 1024 * 1024) return UI.toast('Ukuran berkas maksimal 16 MB', 'err');
    try {
      const fd = new FormData(); fd.append('file', file);
      const r = await UI.api('POST', '/ajax/upload', fd);
      n.media_url = r.media_url; n.media_filename = n.msg_type === 'document' ? r.filename || file.name : ''; refreshNode(n); renderNodePanel(n); markDirty();
    } catch (e) { UI.toast(e.message, 'err'); }
  }

  // ---------- tambah / hapus / duplikat ----------
  function addNode(type, at, link) {
    const r = cv.getBoundingClientRect();
    const c = at || toWorld(r.left + r.width / 2, r.top + r.height / 2);
    const jitter = at ? 0 : (nodes.length % 5) * 24;
    const n = { id: uid(), type, name: '', x: Math.round((at ? c.x : c.x - W / 2 + jitter) / 10) * 10, y: Math.round((at ? c.y - PORT_Y : c.y - 50 + jitter) / 10) * 10, msg_type: 'text', body: '', footer: '', media_url: '', list_button_text: '', webhook_url: '', options: [], ai_instructions: '', ai_knowledge: '', ai_history: 8, ai_source_id: '', is_fallback: false, cond_join: 'and', switch_field: 'pesan', conds: [], hours: [], holidays: [], ...D.extra };
    if (type === 'ask') n.name = 'Pertanyaan';
    if (type === 'hours') { n.name = 'Jam operasional'; n.hours = [1, 2, 3, 4, 5].map((day) => ({ day, open: '08:00', close: '17:00' })); }
    if (type === 'random') { n.name = 'Bagi acak'; n.conds = ['A', 'B'].map((label) => ({ id: uid(), field: 'pesan', operator: 'equals', value: '50', label })); }
    if (type === 'save') n.name = 'Simpan data';
    if (type === 'lookup') n.name = 'Cek tiket';
    if (type === 'end') n.name = 'Selesai';
    if (type === 'set') n.name = 'Atur data';
    if (type === 'label') n.name = 'Label';
    if (type === 'delay') n.name = 'Jeda';
    if (type === 'if') { n.name = 'Cek kondisi'; n.conds = [{ id: uid(), field: 'pesan', operator: 'equals', value: '', label: '' }]; }
    if (type === 'switch') { n.name = 'Pilih jalur'; n.conds = ['1', '2', '3'].map((v) => ({ id: uid(), field: 'pesan', operator: 'equals', value: v, label: '' })); }
    if (type === 'message') n.name = 'Pesan baru';
    if (type === 'ai') { n.name = 'Jawab dengan AI'; n.body = 'Silakan ketik pertanyaan Anda, saya siap membantu 😊'; }
    if (type === 'handoff') n.name = 'Hubungi CS';
    if (type === 'webhook') n.name = 'Webhook';
    if (type === 'global') n.name = 'Kata kunci global';
    nodes.push(n);
    renderNode(n); paintBadges();
    if (link && hasIn(n)) connect(link.from, n.id, link.key);
    select({ kind: 'node', id: n.id }, true);
    markDirty();
  }
  document.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => addNode(b.dataset.add); });
  // palet: dibuka dari tombol "Tambah", atau saat garis dilepas di tempat kosong
  let palCtx = null;
  function openPalette(ctx) {
    palCtx = ctx || null;
    const p = $('palette'); p.classList.remove('hidden');
    p.innerHTML = `<div class="pal-h"><input class="input" id="palQ" placeholder="Cari kotak…" autocomplete="off"><button class="btn btn-light btn-icon btn-sm" id="palX" aria-label="Tutup"><i data-lucide="x"></i></button></div><div class="pal-b">${PALETTE.map((g) => { const items = g[1].filter((x) => !palCtx || !['global', 'note'].includes(x[0])); return items.length ? `<div class="pal-g"><div class="pal-t">${g[0]}</div>${items.map((x) => `<button type="button" class="t-${x[0]}" data-pal="${x[0]}"><span class="bn-ic"><i data-lucide="${TYPES[x[0]].icon}"></i></span><span><b>${x[1]}</b><small>${x[2]}</small></span></button>`).join('')}</div>` : ''; }).join('')}</div>`;
    UI.icons();
    $('palX').onclick = closePalette;
    $('palQ').oninput = () => { const k = $('palQ').value.trim().toLowerCase(); p.querySelectorAll('[data-pal]').forEach((b) => b.classList.toggle('hidden', !!k && !b.textContent.toLowerCase().includes(k))); p.querySelectorAll('.pal-g').forEach((g) => g.classList.toggle('hidden', !g.querySelector('[data-pal]:not(.hidden)'))); };
    $('palQ').onkeydown = (ev) => { if (ev.key === 'Escape') closePalette(); if (ev.key === 'Enter') { const b = p.querySelector('[data-pal]:not(.hidden)'); if (b) b.click(); } };
    p.querySelectorAll('[data-pal]').forEach((b) => { b.onclick = () => { const c = palCtx; closePalette(); addNode(b.dataset.pal, c && c.at, c); }; });
    if (window.innerWidth > 900) $('palQ').focus();
  }
  function closePalette() { $('palette').classList.add('hidden'); palCtx = null; }
  $('btnAdd').onclick = () => ($('palette').classList.contains('hidden') ? openPalette() : closePalette());
  const copyOf = (x) => JSON.parse(JSON.stringify(x));
  const clipOf = (ids) => { const set = new Set(ids.filter((id) => byId(id) && byId(id).type !== 'start')); return { nodes: nodes.filter((n) => set.has(n.id)).map(copyOf), edges: edges.filter((e) => set.has(e.from) && set.has(e.to)).map(copyOf) }; };
  let clip = null;
  function copySel() {
    const c = clipOf(selIds());
    if (!c.nodes.length) return;
    clip = c; try { localStorage.setItem('sendwa-clip', JSON.stringify(c)); } catch (_) { /* tanpa penyimpanan: tetap bisa di tab ini */ }
    UI.toast(`${c.nodes.length} kotak disalin. Tempel dengan Ctrl+V, juga di bot lain.`);
  }
  function pasteClip(c, off) {
    if (!c) { try { c = JSON.parse(localStorage.getItem('sendwa-clip')); } catch (_) { /* abaikan */ } c = c || clip; }
    if (!c || !Array.isArray(c.nodes) || !c.nodes.length) return UI.toast('Belum ada kotak yang disalin', 'err');
    if (nodes.length + c.nodes.length > 200) return UI.toast('Maksimal 200 kotak', 'err');
    let dx = off || 0, dy = off || 0;
    if (!off) { const r = cv.getBoundingClientRect(), p = toWorld(r.left + r.width / 2, r.top + r.height / 2); dx = Math.round(p.x - Math.min(...c.nodes.map((n) => n.x)) - W / 2); dy = Math.round(p.y - Math.min(...c.nodes.map((n) => n.y)) - 60); }
    const ids = new Map(), cids = new Map();
    const add = c.nodes.filter((n) => TYPES[n.type] && n.type !== 'start').map((n) => {
      const x = { ...copyOf(D.extra), hours: [], holidays: [], options: [], conds: [], ...copyOf(n), id: uid(), x: n.x + dx, y: n.y + dy, is_fallback: false };
      ids.set(n.id, x.id); x.conds.forEach((k) => { const o = k.id; k.id = uid(); cids.set(o, k.id); });
      return x;
    });
    nodes.push(...add);
    (c.edges || []).forEach((e) => { if (ids.has(e.from) && ids.has(e.to)) edges.push({ id: uid(), from: ids.get(e.from), to: ids.get(e.to), match_type: e.match_type, match_value: e.match_type === 'case' ? cids.get(e.match_value) || '' : e.match_value }); });
    add.forEach(renderNode); drawEdges(); paintBadges(); selectMany(add.map((n) => n.id)); markDirty();
  }
  const duplicateNode = (n) => pasteClip(clipOf([n.id]), 40);
  async function deleteSelected() {
    if (!sel) return;
    if (sel.kind === 'edge') {
      edges = edges.filter((e) => e.id !== sel.id); sel = null; drawEdges(); renderSide(); markDirty(); return;
    }
    const gone = new Set(selIds().filter((id) => byId(id) && byId(id).type !== 'start'));
    if (!gone.size) return;
    const links = edges.filter((e) => gone.has(e.from) || gone.has(e.to)).length;
    const one = gone.size === 1 ? byId([...gone][0]) : null;
    if ((links || gone.size > 1) && !(await UI.confirm({ title: 'Hapus kotak', text: one ? `Hapus "${nodeName(one)}" beserta ${links} aturan yang terhubung?` : `Hapus ${gone.size} kotak beserta ${links} aturan yang terhubung?`, ok: 'Hapus', danger: true }))) return;
    nodes = nodes.filter((x) => !gone.has(x.id));
    edges = edges.filter((e) => !gone.has(e.from) && !gone.has(e.to));
    gone.forEach((id) => { const el = nodesEl.querySelector(`[data-id="${id}"]`); if (el) el.remove(); });
    sel = null; drawEdges(); renderSide(); paintBadges(); markDirty();
  }

  // ---------- urungkan / ulangi ----------
  const snapNow = () => JSON.stringify({ nodes, edges });
  const hist = { list: [], i: -1, t: null };
  function commitHist() {
    clearTimeout(hist.t); hist.t = null;
    const s = snapNow();
    if (hist.list[hist.i] === s) return;
    hist.list = hist.list.slice(0, hist.i + 1); hist.list.push(s);
    if (hist.list.length > 60) hist.list.shift();
    hist.i = hist.list.length - 1; paintHist();
  }
  function scheduleHist() { clearTimeout(hist.t); hist.t = setTimeout(commitHist, 450); }
  function paintHist() { $('btnUndo').disabled = hist.i <= 0; $('btnRedo').disabled = hist.i >= hist.list.length - 1; }
  function stepHist(d) {
    if (chat.pending) return UI.toast('Simpan atau batalkan dulu usulan AI', 'err');
    if (hist.t) commitHist();
    const s = hist.list[hist.i + d]; if (!s) return;
    hist.i += d; const g = JSON.parse(s); nodes = g.nodes; edges = g.edges; sel = null;
    renderAllNodes(); renderSide(); markDirty(); clearTimeout(hist.t); hist.t = null; paintHist();
  }
  $('btnUndo').onclick = () => stepHist(-1);
  $('btnRedo').onclick = () => stepHist(1);
  // ganti seluruh alur (templat / versi lama); tetap bisa diurungkan
  function loadGraph(g, tidy) {
    if (chat.pending) { UI.toast('Simpan atau batalkan dulu usulan AI', 'err'); return false; }
    commitHist(); nodes = g.nodes; edges = g.edges; sel = null; simReset();
    renderAllNodes(); renderSide(); markDirty(); if (tidy) arrange(); commitHist(); setTimeout(fit, 30);
    return true;
  }

  // ---------- rapikan otomatis: kolom menurut jarak dari Mulai, tinggi kotak sebenarnya ----------
  function arrange() {
    const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
    const loose = nodes.filter((n) => n.type !== 'note' && n.type !== 'start' && !linked.has(n.id)); // kotak tanpa garis: ditata di bawah alur
    const real = nodes.filter((n) => n.type !== 'note' && !loose.includes(n)); if (!real.length) return;
    const H = (n) => { const el = nodesEl.querySelector(`[data-id="${n.id}"]`); return el ? el.offsetHeight : 120; };
    // catatan ikut kotak terdekatnya
    const notes = nodes.filter((n) => n.type === 'note').map((n) => { const near = real.reduce((a, b) => (Math.hypot(b.x - n.x, b.y - n.y) < Math.hypot(a.x - n.x, a.y - n.y) ? b : a)); return { n, near, dx: n.x - near.x, dy: n.y - near.y }; });
    const depth = new Map(), order = [];
    const walk = (roots) => { const qu = []; roots.forEach((r) => { if (!depth.has(r.id)) { depth.set(r.id, 0); order.push(r); qu.push(r); } }); while (qu.length) { const n = qu.shift(); const rank = branchesOf(n).map((b) => b.key); edgesFrom(n.id).slice().sort((a, b) => rank.indexOf(edgeKey(a)) - rank.indexOf(edgeKey(b))).forEach((e) => { const t = byId(e.to); if (t && !depth.has(t.id)) { depth.set(t.id, depth.get(n.id) + 1); order.push(t); qu.push(t); } }); } };
    walk(real.filter((n) => n.type === 'start')); walk(real.filter((n) => n.type === 'global'));
    real.forEach((n) => { if (!depth.has(n.id) && !edges.some((e) => e.to === n.id)) walk([n]); }); real.forEach((n) => { if (!depth.has(n.id)) walk([n]); });
    const cols = []; order.forEach((n) => { const d = depth.get(n.id); (cols[d] = cols[d] || []).push(n); });
    // alur panjang dilipat jadi beberapa baris supaya tetap terbaca
    const per = cols.length > 7 ? Math.ceil(cols.length / Math.ceil(cols.length / 6)) : cols.length;
    const tall = cols.map((c) => c.reduce((a, n) => a + H(n) + 50, -50));
    let top = 40, max = 0;
    cols.forEach((c, d) => { if (d % per === 0) { if (d) top += max + 110; max = Math.max(...tall.slice(d, d + per)); } let y = top + (max - tall[d]) / 2; c.forEach((n) => { n.x = 40 + (d % per) * 340; n.y = Math.round(y / 10) * 10; y += H(n) + 50; }); });
    top += max + 90;
    for (let i = 0; i < loose.length; i += 6) { const row = loose.slice(i, i + 6); row.forEach((n, j) => { n.x = 40 + j * 270; n.y = Math.round(top / 10) * 10; }); top += Math.max(...row.map(H)) + 40; }
    notes.forEach((k) => { k.n.x = k.near.x + k.dx; k.n.y = k.near.y + k.dy; });
    renderAllNodes(); markDirty();
  }
  $('btnTidy').onclick = () => { arrange(); setTimeout(fit, 30); UI.toast('Kotak dirapikan. Ctrl+Z untuk membatalkan.'); };

  // ---------- peta kecil ----------
  let miniRaf = 0;
  let mini = null;
  function drawMini() { if (!miniRaf) miniRaf = requestAnimationFrame(() => { miniRaf = 0; paintMini(); }); }
  function paintMini() {
    const c = $('mini'); if (!c || !c.offsetWidth) return;
    const r = cv.getBoundingClientRect(); if (!r.width || !nodes.length) return;
    const w = c.width = c.offsetWidth * 2, h = c.height = c.offsetHeight * 2, g = c.getContext('2d');
    const vx = -view.x / view.z, vy = -view.y / view.z, vw = r.width / view.z, vh = r.height / view.z;
    const x1 = Math.min(vx, ...nodes.map((n) => n.x)) - 40, y1 = Math.min(vy, ...nodes.map((n) => n.y)) - 40;
    const x2 = Math.max(vx + vw, ...nodes.map((n) => n.x + W)) + 40, y2 = Math.max(vy + vh, ...nodes.map((n) => n.y + 120)) + 40;
    const k = Math.min(w / (x2 - x1), h / (y2 - y1)); const ox = (w - (x2 - x1) * k) / 2, oy = (h - (y2 - y1) * k) / 2;
    mini = { k, x1, y1, ox, oy };
    const X = (x) => ox + (x - x1) * k, Y = (y) => oy + (y - y1) * k;
    g.clearRect(0, 0, w, h);
    nodes.forEach((n) => { g.fillStyle = isSel(n.id) ? '#12a565' : n.type === 'note' ? '#ecd98a' : '#9db3aa'; g.fillRect(X(n.x), Y(n.y), Math.max(3, W * k), Math.max(2, 90 * k)); });
    g.strokeStyle = '#12a565'; g.lineWidth = 2.5; g.strokeRect(X(vx), Y(vy), vw * k, vh * k);
  }
  const miniGo = (ev) => { if (!mini) return; const r = $('mini').getBoundingClientRect(), b = cv.getBoundingClientRect(); const x = ((ev.clientX - r.left) * 2 - mini.ox) / mini.k + mini.x1, y = ((ev.clientY - r.top) * 2 - mini.oy) / mini.k + mini.y1; view.x = b.width / 2 - x * view.z; view.y = b.height / 2 - y * view.z; applyView(); };
  $('mini').addEventListener('pointerdown', (ev) => { ev.stopPropagation(); $('mini').setPointerCapture(ev.pointerId); miniGo(ev); });
  $('mini').addEventListener('pointermove', (ev) => { if (ev.buttons) miniGo(ev); });

  // ---------- cari kotak ----------
  function openSearch() {
    const m = UI.modal({ title: 'Cari kotak', body: '<input class="input" id="fnQ" placeholder="Nama atau isi pesan…" autocomplete="off"><div class="fn-list" id="fnL"></div>' });
    const inp = m.el.querySelector('#fnQ'), box = m.el.querySelector('#fnL');
    const paint = () => {
      const k = inp.value.trim().toLowerCase();
      const hit = nodes.filter((n) => !k || [nodeName(n), n.body, n.var_name, n.label_name, n.form_name].concat((n.options || []).map((o) => o.label)).some((x) => String(x || '').toLowerCase().includes(k))).slice(0, 50);
      box.innerHTML = hit.map((n) => `<button type="button" class="t-${n.type}" data-id="${n.id}"><span class="bn-ic"><i data-lucide="${TYPES[n.type].icon}"></i></span><span><b>${esc(n.type === 'note' ? short(n.body, 40) || TYPES.note.label : nodeName(n))}</b><small>${esc(short(n.body, 70))}</small></span></button>`).join('') || '<div class="small muted" style="padding:14px">Tidak ada kotak yang cocok</div>';
      UI.icons();
    };
    box.onclick = (ev) => { const b = ev.target.closest('[data-id]'); if (!b) return; m.close(); const n = byId(b.dataset.id); if (view.z < 0.6) view.z = 0.8; centerOn(n); select({ kind: 'node', id: n.id }); };
    inp.oninput = paint; inp.onkeydown = (ev) => { if (ev.key === 'Enter') { const b = box.querySelector('[data-id]'); if (b) b.click(); } };
    paint(); inp.focus();
  }
  $('btnFind').onclick = openSearch;

  // ---------- templat & riwayat versi ----------
  $('btnTpl').onclick = async () => {
    try {
      const r = await UI.api('GET', '/ajax/bot-templates');
      const m = UI.modal({ title: 'Templat alur', wide: true, body: `<p class="small muted" style="margin:0 0 12px">Alur di kanvas diganti dengan templat. Belum tersimpan sampai Anda menekan Simpan, dan bisa dibatalkan dengan Ctrl+Z.</p><div class="tpl-grid">${r.templates.map((t) => `<button type="button" data-tpl="${esc(t.id)}"><i data-lucide="${esc(t.icon)}"></i><b>${esc(t.name)}</b><small>${esc(t.desc)}</small></button>`).join('')}</div>` });
      m.el.querySelectorAll('[data-tpl]').forEach((b) => { b.onclick = async () => { try { const g = await UI.api('GET', '/ajax/bot-templates/' + b.dataset.tpl); m.close(); if (loadGraph(g.graph, true)) UI.toast('Templat dimuat. Ganti teks dalam [KURUNG], lalu simpan.'); } catch (e) { UI.toast(e.message, 'err'); } }; });
    } catch (e) { UI.toast(e.message, 'err'); }
  };
  $('btnHist').onclick = async () => {
    try {
      const r = await UI.api('GET', `/ajax/bot/${BOT.id}/versions`);
      const when = (t) => new Date(t).toLocaleString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
      const m = UI.modal({ title: 'Riwayat versi', body: `<p class="small muted" style="margin:0 0 12px">Alur sebelumnya disimpan setiap kali Anda menekan Simpan (20 versi terakhir).</p>${r.versions.length ? `<div class="iss-list">${r.versions.map((v) => `<div class="ver-row"><div><b>${when(v.at)}</b><div class="small muted">${v.nodes} kotak · ${v.edges} garis</div></div><button class="btn btn-light btn-sm" data-ver="${v.id}" type="button">Muat</button></div>`).join('')}</div>` : '<div class="empty" style="padding:18px"><b>Belum ada versi lama</b></div>'}` });
      m.el.querySelectorAll('[data-ver]').forEach((b) => { b.onclick = async () => { try { const g = await UI.api('GET', `/ajax/bot/${BOT.id}/versions/${b.dataset.ver}`); m.close(); if (loadGraph(g.graph)) UI.toast('Versi lama dimuat ke kanvas. Tekan Simpan untuk memakainya.'); } catch (e) { UI.toast(e.message, 'err'); } }; });
    } catch (e) { UI.toast(e.message, 'err'); }
  };

  // ---------- statistik kunjungan ----------
  let visits = null;
  function paintStats() {
    nodesEl.querySelectorAll('.bn-hit').forEach((x) => x.remove());
    if (!visits) return;
    nodes.forEach((n) => { if (n.type === 'note' || n.type === 'global') return; const el = nodesEl.querySelector(`[data-id="${n.id}"]`); if (el) el.insertAdjacentHTML('beforeend', `<span class="bn-hit">${(visits[n.id] || 0).toLocaleString('id-ID')}×</span>`); });
  }
  $('btnStat').onclick = async () => {
    if (visits) { visits = null; $('btnStat').classList.remove('on'); return paintStats(); }
    try { visits = (await UI.api('GET', `/ajax/bot/${BOT.id}/stats?days=7`)).visits; $('btnStat').classList.add('on'); paintStats(); UI.toast('Angka = berapa kali kotak dilewati pelanggan dalam 7 hari'); } catch (e) { UI.toast(e.message, 'err'); }
  };

  let lasso = false; // mode pilih banyak untuk layar sentuh
  $('btnLasso').onclick = () => { lasso = !lasso; $('btnLasso').classList.toggle('on', lasso); cv.classList.toggle('lasso', lasso); };
  document.addEventListener('keydown', (ev) => {
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    const mod = ev.ctrlKey || ev.metaKey, k = ev.key.toLowerCase();
    if (mod && k === 's') { ev.preventDefault(); return save(); }
    if (/INPUT|TEXTAREA|SELECT/.test(tag) || document.querySelector('.modal-back') || $('tab-flow').classList.contains('hidden')) return;
    if (mod && k === 'z') { ev.preventDefault(); return stepHist(ev.shiftKey ? 1 : -1); }
    if (mod && k === 'y') { ev.preventDefault(); return stepHist(1); }
    if (mod && k === 'f') { ev.preventDefault(); return openSearch(); }
    if (mod && k === 'a') { ev.preventDefault(); return selectMany(nodes.map((n) => n.id)); }
    if (mod && k === 'c' && selIds().length && !String(window.getSelection())) { ev.preventDefault(); return copySel(); }
    if (mod && k === 'v') { ev.preventDefault(); return pasteClip(); }
    if (mod && k === 'd' && selIds().length) { ev.preventDefault(); return pasteClip(clipOf(selIds()), 40); }
    if (ev.key === 'Escape') { closePalette(); return select(null); }
    const mv = { arrowleft: [-10, 0], arrowright: [10, 0], arrowup: [0, -10], arrowdown: [0, 10] }[k];
    if (mv && selIds().length) { ev.preventDefault(); selIds().forEach((id) => { const n = byId(id); n.x += mv[0]; n.y += mv[1]; placeNode(n); }); return markDirty(); }
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && sel) { ev.preventDefault(); deleteSelected(); }
  });
  function placeNode(n) { const el = nodesEl.querySelector(`[data-id="${n.id}"]`); el.style.left = n.x + 'px'; el.style.top = n.y + 'px'; layoutEdgesOf(n.id); }

  // ---------- interaksi pointer (geser, sambung, pan, pinch) ----------
  const ptrs = new Map();
  let mode = null;   // {type:'drag'|'pan'|'link'|'pinch', ...}
  let temp = null;
  cv.addEventListener('pointerdown', (ev) => {
    if (ev.target.closest('.bt-tools, .bt-zoom, .bt-pal, .bt-mini')) return;
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); // supaya pintasan papan ketik bekerja di kanvas
    closePalette();
    ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    try { cv.setPointerCapture(ev.pointerId); } catch (e) { /* abaikan */ }
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      if (mode && mode.type === 'lasso') mode.el.remove();
      if (temp) { temp.remove(); temp = null; }
      mode = { type: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
      return;
    }
    const port = ev.target.closest('.bn-port.out');
    const nodeEl = ev.target.closest('.bn');
    const lbl = ev.target.closest('.be-label');
    const hit = ev.target.closest('.be-hit');
    if (port && nodeEl) {
      const n = byId(nodeEl.dataset.id);
      mode = { type: 'link', from: n.id, key: port.dataset.port || null };
      cv.classList.add('linking');
      const NS = 'http://www.w3.org/2000/svg';
      temp = document.createElementNS(NS, 'path'); temp.setAttribute('class', 'be-temp'); svg.appendChild(temp);
      moveTemp(ev);
    } else if (nodeEl) {
      const n = byId(nodeEl.dataset.id);
      if (ev.shiftKey || lasso) { const cur = new Set(selIds()); if (cur.has(n.id)) cur.delete(n.id); else cur.add(n.id); selectMany([...cur]); mode = { type: 'none' }; return; }
      const group = sel && sel.kind === 'multi' && sel.ids.has(n.id);
      if (!group) select({ kind: 'node', id: n.id }, false);
      mode = { type: 'drag', id: n.id, sx: ev.clientX, sy: ev.clientY, set: (group ? [...sel.ids] : [n.id]).map((id) => ({ n: byId(id), ox: byId(id).x, oy: byId(id).y })), moved: false };
    } else if (lbl) {
      mode = { type: 'tap-edge', id: lbl.dataset.id };
    } else if (hit) {
      mode = { type: 'tap-edge', id: hit.parentNode.dataset.id };
    } else if (ev.shiftKey || lasso) {
      const p = toWorld(ev.clientX, ev.clientY); const el = document.createElement('div'); el.className = 'bt-lasso'; world.appendChild(el);
      mode = { type: 'lasso', x: p.x, y: p.y, el, base: selIds() };
    } else {
      mode = { type: 'pan', sx: ev.clientX, sy: ev.clientY, vx: view.x, vy: view.y, moved: false };
      cv.classList.add('panning');
    }
  });
  function moveTemp(ev) {
    const n = byId(mode.from); if (!n) return;
    const p0 = portOut(n, mode.key), p = toWorld(ev.clientX, ev.clientY);
    const dx = Math.max(50, Math.abs(p.x - p0.x) * 0.5);
    temp.setAttribute('d', `M${p0.x},${p0.y} C${p0.x + dx},${p0.y} ${p.x - dx},${p.y} ${p.x},${p.y}`);
  }
  cv.addEventListener('pointermove', (ev) => {
    if (!ptrs.has(ev.pointerId)) return;
    ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (!mode) return;
    if (mode.type === 'pinch') {
      if (ptrs.size < 2) return;
      const [a, b] = [...ptrs.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / mode.d);
      mode.d = d;
    } else if (mode.type === 'drag') {
      const dx = (ev.clientX - mode.sx) / view.z, dy = (ev.clientY - mode.sy) / view.z;
      if (!mode.moved && Math.hypot(dx, dy) * view.z < 4) return;
      mode.moved = true;
      mode.set.forEach((k) => { k.n.x = Math.round(k.ox + dx); k.n.y = Math.round(k.oy + dy); placeNode(k.n); });
      drawMini();
    } else if (mode.type === 'lasso') {
      const p = toWorld(ev.clientX, ev.clientY);
      mode.box = { x1: Math.min(p.x, mode.x), y1: Math.min(p.y, mode.y), x2: Math.max(p.x, mode.x), y2: Math.max(p.y, mode.y) };
      Object.assign(mode.el.style, { left: mode.box.x1 + 'px', top: mode.box.y1 + 'px', width: mode.box.x2 - mode.box.x1 + 'px', height: mode.box.y2 - mode.box.y1 + 'px' });
    } else if (mode.type === 'pan') {
      const dx = ev.clientX - mode.sx, dy = ev.clientY - mode.sy;
      if (!mode.moved && Math.hypot(dx, dy) < 4) return;
      mode.moved = true; view.x = mode.vx + dx; view.y = mode.vy + dy; applyView();
    } else if (mode.type === 'link') {
      moveTemp(ev);
      const over = document.elementFromPoint(ev.clientX, ev.clientY);
      nodesEl.querySelectorAll('.bn.linking-target').forEach((x) => x.classList.remove('linking-target'));
      const t = over && over.closest ? over.closest('.bn') : null;
      if (t && !t.classList.contains('no-in')) t.classList.add('linking-target');
    }
  });
  function endPointer(ev) {
    if (!ptrs.has(ev.pointerId)) return;
    const m = mode;
    ptrs.delete(ev.pointerId);
    try { cv.releasePointerCapture(ev.pointerId); } catch (e) { /* abaikan */ }
    if (m && m.type === 'pinch') { if (ptrs.size < 2) mode = null; return; }
    mode = null;
    cv.classList.remove('panning', 'linking');
    nodesEl.querySelectorAll('.bn.linking-target').forEach((x) => x.classList.remove('linking-target'));
    if (!m) return;
    if (m.type === 'drag' && m.moved) {
      m.set.forEach((k) => { k.n.x = Math.round(k.n.x / 10) * 10; k.n.y = Math.round(k.n.y / 10) * 10; placeNode(k.n); });
      markDirty();
    } else if (m.type === 'lasso') {
      m.el.remove();
      const bx = m.box;
      if (!bx) return lasso ? undefined : select(null);
      selectMany(m.base.concat(nodes.filter((n) => { const el = nodesEl.querySelector(`[data-id="${n.id}"]`); return n.x < bx.x2 && n.x + W > bx.x1 && n.y < bx.y2 && n.y + el.offsetHeight > bx.y1; }).map((n) => n.id)));
    } else if (m.type === 'drag' && !m.moved && ev.type === 'pointerup') {
      openSheet('props');
    } else if (m.type === 'pan' && !m.moved && ev.type === 'pointerup') {
      select(null);
    } else if (m.type === 'tap-edge' && ev.type === 'pointerup') {
      select({ kind: 'edge', id: m.id }, true);
    } else if (m.type === 'link') {
      if (temp) { temp.remove(); temp = null; }
      if (ev.type !== 'pointerup') return;
      const over = document.elementFromPoint(ev.clientX, ev.clientY);
      const t = over && over.closest ? over.closest('.bn') : null;
      if (t) {
        const to = byId(t.dataset.id);
        if (to && hasIn(to)) connect(m.from, to.id, m.key);
        else if (to) UI.toast('Kotak itu tidak bisa menjadi tujuan', 'err');
      } else if (over && over.closest && over.closest('#cv')) openPalette({ from: m.from, key: m.key, at: toWorld(ev.clientX, ev.clientY) });
    }
  }
  cv.addEventListener('pointerup', endPointer);
  cv.addEventListener('pointercancel', endPointer);
  cv.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    if (ev.ctrlKey || ev.metaKey) zoomAt(ev.clientX, ev.clientY, ev.deltaY < 0 ? 1.1 : 1 / 1.1);
    else { view.x -= ev.deltaX; view.y -= ev.deltaY; applyView(); }
  }, { passive: false });

  function connect(fromId, toId, key) {
    const from = byId(fromId);
    if (!from) return;
    let type = 'any', val = '';
    if (isBranch(from) || key) {
      if (!key) return;
      if (key.startsWith('case:')) { type = 'case'; val = key.slice(5); } else type = key;
      edges = edges.filter((x) => !(x.from === fromId && x.match_type === type && x.match_value === val)); // satu tujuan per jalur
      const e2 = { id: uid(), from: fromId, to: toId, match_type: type, match_value: val };
      edges.push(e2);
      drawEdges(); refreshNode(from);
      select({ kind: 'edge', id: e2.id }, true);
      markDirty();
      return;
    }
    if (isPass(from)) { const n0 = edges.length; edges = edges.filter((x) => x.from !== fromId); if (edges.length < n0) UI.toast('Tujuan lama diganti'); }
    if (from.type === 'global') type = 'equals';
    else if (from.type === 'message' && from.options.length) {
      const free = from.options.find((o) => !edges.some((e) => e.from === fromId && e.match_type === 'option' && e.match_value === o.value));
      if (free) { type = 'option'; val = free.value; }
    }
    if (type === 'any' && edges.some((e) => e.from === fromId && e.to === toId && e.match_type === 'any')) return UI.toast('Aturan "selalu" ke kotak ini sudah ada', 'err');
    const e = { id: uid(), from: fromId, to: toId, match_type: type, match_value: val };
    edges.push(e);
    drawEdges(); refreshNode(from);
    select({ kind: 'edge', id: e.id }, true);
    markDirty();
  }

  // ---------- tombol zoom ----------
  $('zIn').onclick = () => { const r = cv.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.2); };
  $('zOut').onclick = () => { const r = cv.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1 / 1.2); };
  $('zFit').onclick = fit;
  window.addEventListener('resize', () => applyView());

  // ---------- pemeriksaan alur ----------
  const graphPayload = () => ({
    nodes: nodes.map((n) => ({ id: n.id, type: n.type, name: n.name, x: n.x, y: n.y, msg_type: n.msg_type, body: n.body, footer: n.footer, media_url: n.media_url, list_button_text: n.list_button_text, webhook_url: n.webhook_url, options: n.options, ai_instructions: n.ai_instructions, ai_knowledge: n.ai_knowledge, ai_history: n.ai_history, ai_source_id: n.ai_source_id, is_fallback: !!n.is_fallback, cond_join: n.cond_join, switch_field: n.switch_field, conds: n.conds, hours: n.hours, holidays: n.holidays, ...Object.fromEntries(Object.keys(D.extra).map((k) => [k, n[k]])) })),
    edges: edges.map((e) => ({ id: e.id, from: e.from, to: e.to, match_type: e.match_type, match_value: e.match_value })),
  });
  let checkTimer = null;
  function scheduleCheck() {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(async () => {
      try { const r = await UI.api('POST', `/ajax/bot/${BOT.id}/check`, { graph: graphPayload() }); issues = r.issues; paintBadges(); } catch (e) { /* abaikan */ }
    }, 1400);
  }
  function showIssues() {
    if (!issues.length) return UI.modal({ title: 'Hasil pemeriksaan', body: '<div class="empty" style="padding:18px"><div class="ic"><i data-lucide="check-circle-2"></i></div><b>Alur siap dipakai</b><div class="small" style="margin-top:4px">Tidak ada masalah ditemukan. Uji dulu lewat tab "Uji coba", lalu aktifkan bot.</div></div>', actions: [{ label: 'Tutup', cls: 'btn-dark' }] });
    const m = UI.modal({
      title: 'Hasil pemeriksaan',
      body: '<div class="iss-list">' + issues.map((i, k) => `<div class="iss-item ${i.level === 'error' ? 'error' : 'warn'}" data-k="${k}"><i data-lucide="${i.level === 'error' ? 'x-circle' : 'alert-triangle'}"></i><span>${esc(i.text)}</span></div>`).join('') + '</div><div class="hint" style="margin-top:10px">Merah harus diperbaiki sebelum bot bisa diaktifkan. Kuning hanya saran.</div>',
      actions: [{ label: 'Tutup', cls: 'btn-dark' }],
    });
    m.el.addEventListener('click', (ev) => {
      const it = ev.target.closest('.iss-item'); if (!it) return;
      const i = issues[Number(it.dataset.k)];
      if (i && i.node_id && byId(i.node_id)) { m.close(); $('tab-flow') && switchTab('flow'); const n = byId(i.node_id); centerOn(n); select({ kind: 'node', id: n.id }); }
    });
  }
  $('issBtn').onclick = async () => { try { const r = await UI.api('POST', `/ajax/bot/${BOT.id}/check`, { graph: graphPayload() }); issues = r.issues; paintBadges(); } catch (e) { /* tampilkan yang ada */ } showIssues(); };
  $('btnCheck').onclick = $('issBtn').onclick;

  // ---------- impor JSON ----------
  $('btnImport').onclick = () => {
    const m = UI.modal({
      title: 'Impor alur dari JSON',
      wide: true,
      body: `<p class="small muted" style="margin:0 0 10px">Tempel JSON alur, atau pilih berkas .json. Alur yang ada sekarang akan <b>diganti</b> (pengaturan bot dan model AI tidak berubah). Ekspor dulu bila ingin menyimpan cadangan.</p>
        <textarea class="input" id="impText" rows="12" spellcheck="false" placeholder='{ "format": "sendwa-bot-flow", "nodes": [ ... ], "edges": [ ... ] }' style="font-family:ui-monospace,Menlo,monospace;font-size:12px"></textarea>
        <div class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap">
          <label class="btn btn-light" style="cursor:pointer"><i data-lucide="file-up"></i><span>Pilih berkas</span><input type="file" id="impFile" accept=".json,application/json,text/plain" hidden></label>
          <button class="btn btn-light" id="impPrompt" type="button"><i data-lucide="sparkles"></i><span>Salin prompt untuk AI</span></button>
        </div>
        <p class="small muted" style="margin:10px 0 0">Cara cepat: klik "Salin prompt untuk AI", tempel ke ChatGPT/Claude, lalu tambahkan deskripsi alur yang Anda mau. Tempel hasil JSON-nya di atas.</p>`,
      actions: [
        { label: 'Batal' },
        { label: 'Impor &amp; ganti alur', cls: 'btn-dark', onClick: async (close, btn) => {
          const text = m.el.querySelector('#impText').value.trim();
          if (!text) { UI.toast('Tempel JSON dulu', 'err'); return; }
          await UI.run(btn, async () => {
            const r = await UI.api('POST', `/ajax/bot/${BOT.id}/import`, { json: text });
            close();
            const err = (r.issues || []).filter((i) => i.level === 'error').length;
            const warn = (r.issues || []).length - err;
            try { sessionStorage.setItem('impMsg', `Impor berhasil: ${r.nodes} node, ${r.edges} garis.` + (err || warn ? ` Pemeriksaan: ${err} kesalahan, ${warn} peringatan.` : '') + (r.notes && r.notes.length ? ' ' + r.notes.join('. ') + '.' : '')); } catch (_) {}
            dirty.graph = false; dirty.settings = false; clearDirty();
            location.reload();
          });
        } },
      ],
    });
    const ta = m.el.querySelector('#impText');
    m.el.querySelector('#impFile').onchange = (ev) => {
      const f = ev.target.files && ev.target.files[0]; if (!f) return;
      if (f.size > 1.5 * 1024 * 1024) { UI.toast('Berkas terlalu besar', 'err'); return; }
      const rd = new FileReader(); rd.onload = () => { ta.value = String(rd.result || ''); }; rd.readAsText(f);
    };
    m.el.querySelector('#impPrompt').onclick = async () => {
      try { const r = await UI.api('GET', '/ajax/bot-ai-prompt'); await navigator.clipboard.writeText(r.prompt); UI.toast('Prompt disalin. Tempel ke AI Anda.'); }
      catch (e) { UI.toast('Gagal menyalin prompt', 'err'); }
    };
  };
  try { const im = sessionStorage.getItem('impMsg'); if (im) { sessionStorage.removeItem('impMsg'); UI.toast(im); } } catch (_) {}

  // ---------- simpan ----------
  function settingsPayload() {
    const o = {
      name: $('sName').value, bot_name: $('sBotName').value,
      fallback_mode: (document.querySelector('input[name="fb"]:checked') || {}).value || 'repeat',
      fallback_text: $('sFbText').value, miss_limit: $('sMiss').value, handoff_text: $('sHand').value, release_text: $('sRel').value,
      idle_minutes: $('sIdle').value, human_return_hours: $('sHuman').value,
      humanize: $('sHuman2').checked, test_mode: $('sTestMode').checked, test_numbers: $('sTestNumbers').value,
    };
    return o;
  }
  const paintTestBadge = () => { $('testBadge').classList.toggle('hidden', !(BOT.test_mode && Number(BOT.test_mode) === 1)); };
  paintTestBadge();
  let saving = false;
  async function save() {
    if (saving) return false;
    saving = true;
    const btn = $('btnSave');
    btn.disabled = true;
    try {
      if (dirty.settings) {
        const r = await UI.api('PATCH', `/ajax/bot/${BOT.id}/settings`, settingsPayload());
        Object.assign(BOT, r.bot || {});
        paintTestBadge();
        dirty.settings = false;
      }
      if (dirty.graph) {
        const r = await UI.api('PUT', `/ajax/bot/${BOT.id}/graph`, graphPayload());
        if (r.idMap && Object.keys(r.idMap).length) {
          nodes.forEach((n) => { if (r.idMap[n.id]) n.id = r.idMap[n.id]; });
          edges.forEach((e) => { if (r.idMap[e.from]) e.from = r.idMap[e.from]; if (r.idMap[e.to]) e.to = r.idMap[e.to]; });
          if (sel && sel.kind === 'node' && r.idMap[sel.id]) sel.id = r.idMap[sel.id];
          renderAllNodes();
        }
        issues = r.issues || []; paintBadges();
        dirty.graph = false;
      }
      clearDirty();
      UI.toast('Bot disimpan');
      return true;
    } catch (e) {
      UI.toast(e.message, 'err');
      return false;
    } finally { saving = false; btn.disabled = false; UI.icons(); }
  }
  $('btnSave').onclick = save;
  window.addEventListener('beforeunload', (ev) => { if (anyDirty()) { ev.preventDefault(); ev.returnValue = ''; } });

  // ---------- aktif / nonaktif ----------
  $('botActive').addEventListener('change', async () => {
    const box = $('botActive'); const want = box.checked;
    box.disabled = true;
    try {
      if (want && anyDirty() && !(await save())) throw new Error('Simpan dulu perubahan Anda');
      await UI.api('POST', `/ajax/bot/${BOT.id}/active`, { active: want });
      $('stateTxt').textContent = want ? 'Bot aktif' : 'Bot nonaktif';
      UI.toast(want ? 'Bot diaktifkan. Pesan masuk kini dijawab bot.' : 'Bot dinonaktifkan');
    } catch (e) { box.checked = !want; UI.toast(e.message, 'err'); } finally { box.disabled = false; }
  });

  // ---------- tab ----------
  function switchTab(t) {
    document.querySelectorAll('#botTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    ['flow', 'ai', 'set'].forEach((k) => $('tab-' + k).classList.toggle('hidden', k !== t));
    if (t === 'flow') { applyView(); edges.forEach(layoutEdge); }
  }
  document.querySelectorAll('#botTabs button').forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
  $('devSel').onchange = async (ev) => {
    const to = ev.target.value;
    if (anyDirty() && !(await UI.confirm({ title: 'Perubahan belum disimpan', text: 'Pindah device akan membuang perubahan bot yang belum disimpan. Lanjutkan?', ok: 'Pindah' }))) { ev.target.value = D.devId; return; }
    clearDirty(); location.href = '/bot?device=' + encodeURIComponent(to);
  };

  // ---------- tab Model AI ----------
  let aiModels = D.models || [];
  const MODEL_HINTS = {
    openai: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1'],
    gemini: ['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-2.5-pro'],
    claude: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'],
    dattio: ['glm-5.2', 'glm-5.3', 'deepseek-v4-flash', 'deepseek-v4-pro', 'kimi-k2.8'],
  };
  const provLabel = (k) => (D.providers[k] && D.providers[k].label) || k;
  const modelName = (m) => (m.label ? m.label + ' · ' : '') + provLabel(m.provider) + ' · ' + m.model;
  const sinceTxt = (t) => { if (!t) return ''; const d = new Date(String(t).replace(' ', 'T') + UI.TZ); return isNaN(d) ? '' : d.toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
  function paintModelList() {
    const box = $('mList');
    if (!aiModels.length) {
      box.innerHTML = '<div class="empty" style="padding:22px"><div class="ic"><i data-lucide="sparkles"></i></div><b>Belum ada model AI</b><div class="small" style="margin-top:4px">Tambahkan minimal satu model dan API key agar kotak AI bisa menjawab.</div></div>';
    } else {
      box.innerHTML = aiModels.map((m, i) => {
        let st = '<span class="small" style="color:var(--muted)">Belum pernah dipakai</span>';
        if (m.last_status === 'ok') st = `<span class="small" style="color:#1c8a55">Terakhir berhasil ${sinceTxt(m.last_used_at)}</span>`;
        if (m.last_status === 'error') st = `<span class="small" style="color:#cf2f35">Terakhir gagal ${sinceTxt(m.last_used_at)}: ${esc(m.last_error)}</span>`;
        return `<div class="mrow ${m.is_enabled ? '' : 'off'}" data-id="${m.id}">
          <div class="mnum">${i + 1}</div>
          <div class="mmain"><b>${esc(modelName(m))}</b>${i === 0 ? ' <span class="badge plain" style="padding:2px 8px;font-size:11px">Utama</span>' : ' <span class="badge plain" style="padding:2px 8px;font-size:11px">Cadangan</span>'}<div>${st}</div></div>
          <label class="switch" title="Aktif / nonaktif"><input type="checkbox" data-m="toggle" ${m.is_enabled ? 'checked' : ''}><span></span></label>
          <div class="mact">
            <button class="btn btn-light btn-icon btn-sm" data-m="up" ${i === 0 ? 'disabled' : ''} aria-label="Naikkan"><i data-lucide="arrow-up"></i></button>
            <button class="btn btn-light btn-icon btn-sm" data-m="down" ${i === aiModels.length - 1 ? 'disabled' : ''} aria-label="Turunkan"><i data-lucide="arrow-down"></i></button>
            <button class="btn btn-light btn-sm" data-m="test">Tes</button>
            <button class="btn btn-light btn-sm" data-m="edit">Ubah</button>
            <button class="btn btn-light btn-icon btn-sm" data-m="del" aria-label="Hapus"><i data-lucide="trash-2"></i></button>
          </div></div>`;
      }).join('');
    }
    $('mAdd').disabled = aiModels.length >= D.maxModels;
    $('mCount').textContent = aiModels.length + ' / ' + D.maxModels;
    UI.icons();
  }
  function setModels(r) { aiModels = r.models || aiModels; paintModelList(); }

  function modelForm(m) {
    const prov = m ? m.provider : 'openai';
    const docLink = (k) => { const d = D.docs[k]; return d ? `<a href="${esc(d.url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:underline">${esc(d.text)}</a>` : ''; };
    const body = `<div class="field"><label>Penyedia AI</label><select class="input" id="mfProv">${Object.keys(D.providers).map((k) => `<option value="${k}" ${k === prov ? 'selected' : ''}>${esc(D.providers[k].label)}</option>`).join('')}</select><div class="hint" id="mfDoc">${docLink(prov)}</div></div>
      <div class="field"><label>Model</label><input class="input" id="mfModel" list="mfModels" maxlength="80" autocomplete="off" value="${esc(m ? m.model : D.providers[prov].model)}"><datalist id="mfModels"></datalist><div class="hint" id="mfModelHint"></div></div>
      <div class="field"><label>API key</label><input class="input" id="mfKey" type="password" autocomplete="new-password" placeholder="${m ? 'Tersimpan. Isi hanya bila ingin menggantinya' : 'Tempel API key di sini'}"><div class="hint">Disimpan terenkripsi di server dan tidak pernah ditampilkan lagi.</div></div>
      <div class="field"><label>Nama (opsional)</label><input class="input" id="mfLabel" maxlength="80" value="${esc(m ? m.label : '')}" placeholder="Contoh: Akun utama"></div>`;
    return body;
  }
  function wireModelForm() {
    const refresh = (reset) => {
      const k = $('mfProv').value;
      $('mfModels').innerHTML = (MODEL_HINTS[k] || []).map((x) => `<option value="${x}">`).join('');
      if (reset) $('mfModel').value = (D.providers[k] && D.providers[k].model) || '';
      const d = D.docs[k];
      $('mfDoc').innerHTML = d ? `<a href="${esc(d.url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:underline">${esc(d.text)}</a>` : '';
      $('mfModelHint').textContent = k === 'dattio' ? 'Daftar model lengkap ada di dokumentasi Dattio AI. Satu API key berlaku untuk semua modelnya.' : '';
    };
    $('mfProv').onchange = () => refresh(true);
    refresh(false);
  }
  function openModelForm(m) {
    const picked = { id: m ? m.id : null };
    const dlg = UI.modal({
      title: m ? 'Ubah model AI' : 'Tambah model AI', body: modelForm(m),
      actions: [
        { label: 'Batal', cls: 'btn-light' },
        { label: 'Tes koneksi', cls: 'btn-light', onClick: (close, b) => UI.run(b, async () => {
          const r = await UI.api('POST', `/ajax/bot/${BOT.id}/ai-test`, { provider: $('mfProv').value, model: $('mfModel').value, key: $('mfKey').value, model_id: picked.id || undefined });
          UI.toast('Koneksi berhasil' + (r.reply ? ` (balasan: ${r.reply})` : ''));
        }) },
        { label: 'Simpan', cls: 'btn-dark', onClick: (close, b) => UI.run(b, async () => {
          const body = { provider: $('mfProv').value, model: $('mfModel').value, label: $('mfLabel').value, key: $('mfKey').value };
          const r = m ? await UI.api('PATCH', `/ajax/bot/${BOT.id}/ai-models/${m.id}`, body) : await UI.api('POST', `/ajax/bot/${BOT.id}/ai-models`, body);
          setModels(r); close(); UI.toast(m ? 'Model diperbarui' : 'Model ditambahkan'); refreshIssues();
        }) },
      ],
    });
    wireModelForm();
    return dlg;
  }
  async function refreshIssues() { try { const r = await UI.api('POST', `/ajax/bot/${BOT.id}/check`, { graph: graphPayload() }); issues = r.issues; paintBadges(); } catch (e) { /* abaikan */ } }
  $('mAdd').onclick = () => openModelForm(null);
  $('mList').addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-m]');
    if (!b || b.dataset.m === 'toggle') return;
    const row = b.closest('.mrow'); const id = row.dataset.id; const i = aiModels.findIndex((x) => x.id === id); const m = aiModels[i];
    if (!m) return;
    const kind = b.dataset.m;
    if (kind === 'edit') return openModelForm(m);
    if (kind === 'test') return UI.run(b, async () => { const r = await UI.api('POST', `/ajax/bot/${BOT.id}/ai-test`, { model_id: id }); UI.toast('Koneksi berhasil' + (r.reply ? ` (balasan: ${r.reply})` : '')); });
    if (kind === 'up' || kind === 'down') {
      const j = kind === 'up' ? i - 1 : i + 1; if (j < 0 || j >= aiModels.length) return;
      const ids = aiModels.map((x) => x.id); [ids[i], ids[j]] = [ids[j], ids[i]];
      try { setModels(await UI.api('POST', `/ajax/bot/${BOT.id}/ai-models-order`, { ids })); } catch (e) { UI.toast(e.message, 'err'); }
      return;
    }
    if (kind === 'del') {
      if (!(await UI.confirm({ title: 'Hapus model AI', text: `Hapus "${modelName(m)}" beserta API key-nya?${aiModels.length === 1 ? ' Kotak AI tidak bisa menjawab sampai Anda menambah model lagi.' : ''}`, ok: 'Hapus', danger: true }))) return;
      try { setModels(await UI.api('DELETE', `/ajax/bot/${BOT.id}/ai-models/${id}`)); UI.toast('Model dihapus'); refreshIssues(); } catch (e) { UI.toast(e.message, 'err'); }
    }
  });
  $('mList').addEventListener('change', async (ev) => {
    const t = ev.target; if (t.dataset.m !== 'toggle') return;
    const id = t.closest('.mrow').dataset.id;
    try { setModels(await UI.api('PATCH', `/ajax/bot/${BOT.id}/ai-models/${id}`, { is_enabled: t.checked })); refreshIssues(); } catch (e) { UI.toast(e.message, 'err'); t.checked = !t.checked; }
  });
  paintModelList();

  // ---------- tab pengaturan ----------
  ['tab-set'].forEach((id) => {
    $(id).addEventListener('input', () => markDirty('settings'));
    $(id).addEventListener('change', () => markDirty('settings'));
  });
  $('delBot').onclick = async () => {
    if (!(await UI.confirm({ title: 'Hapus bot', text: 'Hapus bot beserta seluruh alurnya? Tindakan ini tidak bisa dibatalkan.', ok: 'Hapus bot', danger: true }))) return;
    try { await UI.api('DELETE', `/ajax/bot/${BOT.id}`); clearDirty(); location.href = '/bot?device=' + encodeURIComponent(D.devId); } catch (e) { UI.toast(e.message, 'err'); }
  };

  // ---------- simulator ----------
  let simNode = null;
  const sim = { state: { mode: 'bot', nodeId: null, miss: 0, vars: {}, labels: [] }, log: [], history: [], busy: false, human: false, typing: '', skip: false, run: 0, real: true };
  const fmtTxt = (t) => esc(t || '').replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1<b>$2</b>').replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?]|$)/g, '$1<i>$2</i>');
  function simReset() {
    sim.state = { mode: 'bot', nodeId: null, miss: 0, vars: {}, labels: [] }; sim.log = []; sim.history = []; sim.human = false; simNode = null; sim.run += 1; sim.busy = false; sim.typing = '';
    nodesEl.querySelectorAll('.bn.simact,.bn.simpath').forEach((x) => x.classList.remove('simact', 'simpath'));
    if (sideTab === 'sim') renderSim();
  }
  // mulai uji coba langsung dari sebuah kotak
  function simFrom(n) {
    simReset(); setSideTab('sim'); sim.log.push({ k: 'note', text: 'Mulai dari kotak "' + nodeName(n) + '"' });
    sim.jump = n.id; simSend({ text: 'halo' });
  }
  function paintSimPath(path) {
    nodesEl.querySelectorAll('.bn.simpath').forEach((x) => x.classList.remove('simpath'));
    (path || []).forEach((id) => { const el = nodesEl.querySelector(`[data-id="${id}"]`); if (el) el.classList.add('simpath'); });
  }
  function paintSimNode() {
    nodesEl.querySelectorAll('.bn.simact').forEach((x) => x.classList.remove('simact'));
    const el = simNode && nodesEl.querySelector(`[data-id="${simNode}"]`);
    if (el) el.classList.add('simact');
  }
  function renderSim() {
    const body = $('sideBody');
    body.innerHTML = `<div class="sim">
      <div class="sim-head"><div style="flex:1"><b>Uji coba bot</b><div class="sim-state" id="simState"></div></div><button class="btn btn-light btn-sm" id="simReset" type="button"><i data-lucide="rotate-ccw"></i><span>Ulang</span></button></div>
      <div class="sim-msgs" id="simMsgs"></div>
      <label class="check" style="margin:6px 2px"><span class="switch"><input type="checkbox" id="simReal" ${sim.real ? 'checked' : ''}><span></span></span>Ikuti jeda device &amp; efek mengetik</label>
      <div class="sim-data" id="simData"></div>
      <div class="row" style="gap:6px;margin-top:6px"><button class="btn btn-light btn-sm" id="simPhoto" type="button"><i data-lucide="image"></i><span>Kirim foto contoh</span></button><button class="btn btn-light btn-sm hidden" id="simIdle" type="button"><i data-lucide="hourglass"></i><span>Anggap tidak dibalas</span></button></div>
      <form class="sim-in" id="simForm"><input class="input" id="simText" maxlength="500" placeholder="Ketik sebagai pelanggan…" autocomplete="off"><button class="btn btn-dark btn-icon" aria-label="Kirim"><i data-lucide="send"></i></button></form>
      <div class="hint" style="margin-top:8px">Memakai alur di layar (belum perlu disimpan). Webhook tidak dipanggil. AI memakai API key Anda.</div></div>`;
    UI.icons();
    paintSimLog();
    $('simPhoto').onclick = () => simSend({ text: '', media: true });
    $('simIdle').onclick = () => simSend({ text: '', timeout: true });
    $('simReset').onclick = () => { simReset(); };
    $('simReal').onchange = () => { sim.real = $('simReal').checked; if (!sim.real) sim.skip = true; };
    $('simForm').onsubmit = (ev) => { ev.preventDefault(); const t = $('simText').value.trim(); if (t) { $('simText').value = ''; simSend({ text: t }); } };
    updateSimState();
  }
  function updateSimState() {
    const el = $('simState'); if (!el) return;
    const n = sim.state.nodeId ? byId(sim.state.nodeId) : null;
    $('simIdle').classList.toggle('hidden', !(n && !sim.human && edges.some((e) => e.from === n.id && e.match_type === 'timeout')));
    $('simData').innerHTML = Object.entries(sim.state.vars || {}).map(([k, v]) => `<span><b>${esc(k)}</b> ${esc(short(v, 28))}</span>`).join('') + (sim.state.labels || []).map((l) => `<span class="lb">${esc(l)}</span>`).join('');
    el.textContent = sim.human ? 'Mode CS: bot berhenti membalas' : (n ? `Menunggu di: ${nodeName(n)}${sim.state.mode === 'ai' ? ' (mode AI)' : ''}` : 'Percakapan baru');
  }
  function paintSimLog() {
    const box = $('simMsgs'); if (!box) return;
    box.innerHTML = sim.log.map((m, i) => {
      if (m.k === 'me') return `<div class="sb me">${fmtTxt(m.text)}</div>`;
      if (m.k === 'note') return `<div class="sb-note ${m.cls || ''}">${esc(m.text)}</div>`;
      let h = `<div class="sb bot">${m.img ? `<img src="${esc(m.img)}" alt="">` : ''}${fmtTxt(m.text)}${m.footer ? `<div class="ft">${esc(m.footer)}</div>` : ''}</div>`;
      if (m.opts && m.opts.length) {
        const last = i === sim.log.length - 1 || sim.log.slice(i + 1).every((x) => x.k !== 'me');
        h += `<div class="sb-opts">${m.opts.map((o) => `<button type="button" data-v="${esc(o.value)}" data-l="${esc(o.label)}" ${last && !sim.human ? '' : 'disabled'}>${esc(o.label)}</button>`).join('')}</div>`;
      }
      return h;
    }).join('');
    if (sim.typing) box.insertAdjacentHTML('beforeend', `<div class="sb-note" id="simTyping">${esc(sim.typing)}</div>`);
    box.scrollTop = box.scrollHeight;
    box.querySelectorAll('.sb-opts button').forEach((b) => { b.onclick = () => simSend({ text: b.dataset.l, reply: b.dataset.v }); });
  }
  async function simSend(input) {
    if (sim.busy) return;
    if (input.timeout) sim.log.push({ k: 'note', text: '⏳ Pelanggan tidak membalas' });
    else { sim.log.push({ k: 'me', text: input.media ? '📷 Foto' : input.text }); sim.history.push({ role: 'user', text: input.media ? '[foto]' : input.text }); }
    paintSimLog();
    if (sim.human) { sim.log.push({ k: 'note', text: 'Bot tidak membalas (percakapan di tangan CS). Klik "Ulang" untuk mulai lagi.', cls: '' }); return paintSimLog(); }
    sim.busy = true; sim.skip = false; sim.typing = 'mengetik…'; paintSimLog();
    const run = ++sim.run;
    const wait = async (ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms && !sim.skip && sim.run === run) await new Promise((ok) => setTimeout(ok, 100)); };
    try {
      let g = graphPayload();
      if (sim.jump) { const s0 = g.nodes.find((n) => n.type === 'start'); if (s0) g = { nodes: g.nodes, edges: g.edges.filter((e) => e.from !== s0.id && (byId(e.from) || {}).type !== 'global').concat([{ from: s0.id, to: sim.jump, match_type: 'any', match_value: '' }]) }; sim.jump = null; }
      const r = await UI.api('POST', `/ajax/bot/${BOT.id}/simulate`, { graph: g, state: sim.state, input, history: sim.history.slice(-20) });
      if (sim.run !== run) return;
      const pace = r.pace || { min: 3, max: 8, humanize: true };
      paintSimPath(r.path);
      for (const o of r.out) {
        if (o.type === '_wait') { if (sim.real && !sim.skip) { sim.typing = `jeda ${o.seconds} detik…`; paintSimLog(); await wait(o.seconds * 1000); if (sim.run !== run) return; } continue; }
        if (sim.real && !sim.skip) {
          // sama seperti pengiriman asli: jeda device + status "mengetik" (bila diaktifkan)
          const delay = (pace.min + Math.random() * (pace.max - pace.min)) * 1000;
          const len = String(o.text || '').length;
          const typing = pace.humanize ? Math.round(Math.min(9000, Math.max(1500, len * 50 + 300 + Math.random() * 900))) : 0;
          const total = Math.max(delay, typing);
          if (typing) {
            sim.typing = 'jeda kirim…'; paintSimLog(); await wait(total - typing);
            sim.typing = 'mengetik…'; paintSimLog(); await wait(typing);
          } else { sim.typing = 'jeda kirim…'; paintSimLog(); await wait(total); }
          if (sim.run !== run) return;
        }
        sim.typing = '';
        if (o.type === 'buttons') sim.log.push({ k: 'bot', text: o.text, footer: o.footer, opts: o.buttons.map((b) => ({ label: b.label, value: b.value })) });
        else if (o.type === 'list') sim.log.push({ k: 'bot', text: o.text, footer: o.footer, opts: o.sections[0].rows.map((x) => ({ label: x.title, value: x.id })) });
        else if (o.type === 'image') sim.log.push({ k: 'bot', text: o.text || '', img: o.media_url });
        else if (MEDIA[o.type]) sim.log.push({ k: 'bot', text: '📎 ' + MEDIA[o.type][0] + (o.filename ? ': ' + o.filename : '') + (o.text ? '\n' + o.text : '') });
        else sim.log.push({ k: 'bot', text: o.text });
        if (o.text) sim.history.push({ role: 'assistant', text: o.text });
        paintSimLog();
      }
      (r.events || []).forEach((e) => {
        if (e.type === 'handoff') { sim.human = true; sim.log.push({ k: 'note', cls: 'hand', text: '🙋 Diserahkan ke CS (' + ({ node: 'kotak Hubungi CS', miss: 'tidak paham berulang kali', ai: 'AI menyerahkan', ai_error: 'AI bermasalah' }[e.reason] || e.reason) + '). Bot berhenti.' }); }
        else if (e.type === 'var') sim.log.push({ k: 'note', text: `📝 ${e.key} = ${e.value || '-'}` });
        else if (e.type === 'label') sim.log.push({ k: 'note', text: `🏷 ${e.op === 'add' ? '+' : '−'} ${e.name}` });
        else sim.log.push({ k: 'note', cls: /gagal|fail|simula/i.test(e.text) ? 'err' : '', text: e.text });
      });
      sim.state = r.state; delete sim.state.timeout; simNode = r.state.nodeId;
      if (!r.out.length && !(r.events || []).length) sim.log.push({ k: 'note', text: '(bot tidak membalas apa pun)' });
    } catch (e) { sim.log.push({ k: 'note', cls: 'err', text: e.message }); }
    if (sim.run === run) { sim.busy = false; sim.typing = ''; }
    paintSimLog(); updateSimState(); paintSimNode();
  }


  // ---------- Chat AI: AI memperbaiki alur sesuai fitur SendWA (hasil berupa usulan: Simpan atau Batalkan) ----------
  const chat = { draft: '', t0: 0, log: [], busy: false, pending: null, snap: null, marks: { added: [], changed: [] } };
  function paintAiMarks() {
    nodesEl.querySelectorAll('.aimark-new,.aimark-mod').forEach((x) => x.classList.remove('aimark-new', 'aimark-mod'));
    if (!chat.pending) return;
    chat.marks.added.forEach((id) => { const el = nodesEl.querySelector(`[data-id="${id}"]`); if (el) el.classList.add('aimark-new'); });
    chat.marks.changed.forEach((id) => { const el = nodesEl.querySelector(`[data-id="${id}"]`); if (el) el.classList.add('aimark-mod'); });
  }
  const typingText = () => 'AI sedang menyusun perubahan…' + ' ' + Math.max(0, Math.round((Date.now() - chat.t0) / 1000)) + ' ' + 'dtk';
  setInterval(() => { const el = document.getElementById('chatTyping'); if (el && chat.busy) el.textContent = typingText(); }, 1000);
  function paintChatLog() {
    const box = $('chatMsgs'); if (!box) return;
    if (!chat.log.length && !chat.busy) {
      box.innerHTML = `<div class="ch-empty"><b>Minta AI memperbaiki alur Anda</b><p>AI membaca alur di kanvas dan fitur SendWA, lalu langsung mengubahnya. Hasilnya berupa usulan: Anda bisa <b>Simpan</b> atau <b>Batalkan</b>.</p>
        <div class="ch-chips">${['Periksa dan perbaiki alur ini', 'Tambah menu jam operasional', 'Buat menu jadi teks bernomor 1, 2, 3', 'Tambah kata kunci global "menu"'].map((t) => `<button type="button" data-q="${esc(t)}">${esc(t)}</button>`).join('')}</div></div>`;
      box.querySelectorAll('[data-q]').forEach((b) => { b.onclick = () => { chat.draft = b.dataset.q; $('chatText').value = chat.draft; $('chatText').focus(); }; });
      return;
    }
    box.innerHTML = chat.log.map((m) => m.role === 'user'
      ? `<div class="ch-me">${esc(m.text)}</div>`
      : `<div class="ch-ai${m.err ? ' err' : ''}">${m.err ? esc(m.text) : `<ul>${m.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>`}</div>`).join('')
      + (chat.busy ? '<div class="ch-ai typing" id="chatTyping">' + typingText() + '</div>' : '');
    box.scrollTop = box.scrollHeight;
  }
  function paintPending() {
    const bar = $('chatPend'); if (!bar) return;
    if (!chat.pending) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
    const p = chat.pending;
    bar.classList.remove('hidden');
    bar.innerHTML = `<div class="small"><b>Usulan AI belum disimpan.</b> ${p.added ? `<span class="ch-k n">${p.added} baru</span>` : ''}${p.changed ? `<span class="ch-k m">${p.changed} diubah</span>` : ''}${p.removed ? `<span class="ch-k r">${p.removed} dihapus</span>` : ''}
      <div class="muted" style="margin-top:2px">Kotak yang berubah diberi tanda warna di kanvas. Batalkan mengembalikan alur seperti sebelum usulan.</div></div>
      <div class="row" style="gap:8px;margin-top:8px"><button class="btn btn-dark btn-sm" id="chatApply" type="button"><i data-lucide="check"></i><span>Simpan perubahan</span></button><button class="btn btn-light btn-sm" id="chatCancel" type="button"><i data-lucide="x"></i><span>Batalkan</span></button></div>`;
    UI.icons();
    $('chatApply').onclick = async (ev) => {
      await UI.run(ev.currentTarget, async () => {
        if (!(await save())) return;
        chat.pending = null; chat.snap = null; chat.marks = { added: [], changed: [] };
        chat.log.push({ role: 'ai', bullets: ['Perubahan tersimpan.'] });
        paintAiMarks(); paintPending(); paintChatLog();
      });
    };
    $('chatCancel').onclick = () => {
      const s = chat.snap;
      if (s) { nodes = s.nodes; edges = s.edges; issues = s.issues; sel = null; if (!s.dirty) { dirty.graph = false; if (!dirty.settings) clearDirty(); } renderAllNodes(); renderSide(); }
      chat.pending = null; chat.snap = null; chat.marks = { added: [], changed: [] };
      chat.log.push({ role: 'ai', bullets: ['Usulan dibatalkan. Alur kembali seperti semula.'] });
      paintAiMarks(); paintPending(); paintChatLog(); setSideTab('chat');
    };
  }
  async function chatSend(text) {
    if (chat.busy) return;
    text = String(text || '').trim(); if (!text) return;
    chat.log.push({ role: 'user', text });
    const history = chat.log.slice(0, -1).filter((m) => !m.err).slice(-6).map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', text: m.role === 'user' ? m.text : m.bullets.join('; ') }));
    chat.busy = true; chat.t0 = Date.now(); chat.draft = ''; $('chatText').value = ''; paintChatLog(); $('chatSend').disabled = true;
    try {
      // jawaban AI bisa lama (>100 dtk): server menjalankannya di latar belakang, kita cek hasilnya berkala
      const job = await UI.api('POST', `/ajax/bot/${BOT.id}/assist`, { message: text, graph: graphPayload(), history });
      let r = null; let fails = 0;
      while (!r) {
        await new Promise((ok) => setTimeout(ok, 2000));
        if (Date.now() - chat.t0 > 15 * 60000) throw new Error('AI terlalu lama merespons. Coba lagi.');
        try {
          const p = await UI.api('GET', `/ajax/bot/${BOT.id}/assist/${job.job_id}`);
          fails = 0;
          if (p.status === 'error') throw Object.assign(new Error(p.message), { code: p.code, final: true });
          if (p.status !== 'running') r = p;
        } catch (e) {
          if (e.final || e.status === 404 || (e.status >= 400 && e.status < 500 && e.status !== 429) || ++fails >= 6) throw e;
        }
      }
      const extra = [];
      if (r.graph) {
        if (!chat.snap) chat.snap = { nodes: JSON.parse(JSON.stringify(nodes)), edges: JSON.parse(JSON.stringify(edges)), issues, dirty: dirty.graph };
        nodes = r.graph.nodes; edges = r.graph.edges; issues = r.issues || []; sel = null;
        chat.marks = { added: r.added || [], changed: r.changed || [] };
        chat.pending = { added: (r.added || []).length, changed: (r.changed || []).length, removed: r.removed || 0 };
        markDirty('graph'); renderAllNodes(); setTimeout(fit, 30);
        const errs = (issues || []).filter((i) => i.level === 'error').length;
        if (errs) extra.push(`Masih ada ${errs} masalah di alur. Minta AI memperbaikinya atau cek lewat tombol Periksa.`);
      }
      chat.log.push({ role: 'ai', bullets: r.bullets.concat(extra) });
    } catch (e) {
      chat.log.push({ role: 'ai', err: true, text: e.message });
    }
    chat.busy = false; paintChatLog(); paintPending();
    const sb = $('chatSend'); if (sb) sb.disabled = false;
  }
  function renderChat() {
    const body = $('sideBody');
    body.innerHTML = `<div class="chat">
      <div class="ch-head"><div style="flex:1"><b>Chat AI</b><div class="sim-state">Memakai model dari menu Konfigurasi AI</div></div></div>
      <div class="ch-msgs" id="chatMsgs"></div>
      <div class="ch-pend hidden" id="chatPend"></div>
      <form class="sim-in" id="chatForm"><textarea class="input" id="chatText" rows="2" maxlength="2000" placeholder="Contoh: tambahkan menu Cek Laporan setelah menu 4">${esc(chat.draft)}</textarea><button class="btn btn-dark btn-icon" id="chatSend" aria-label="Kirim"><i data-lucide="send"></i></button></form>
    </div>`;
    UI.icons(); paintChatLog(); paintPending();
    $('chatText').oninput = () => { chat.draft = $('chatText').value; };
    $('chatForm').onsubmit = (ev) => { ev.preventDefault(); chatSend($('chatText').value); };
    $('chatText').onkeydown = (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); chatSend($('chatText').value); } };
    if (chat.busy) $('chatSend').disabled = true;
  }

  // ---------- mulai ----------
  renderAllNodes();
  commitHist(); paintHist();
  setTimeout(fit, 30);
  renderSide();
})();

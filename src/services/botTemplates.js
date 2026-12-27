// Templat alur siap pakai (dua bahasa). Ditulis dalam format portabel yang sama dengan ekspor/impor.
const E = (from, to, match_type = 'any', match_value) => ({ from, to, match_type, ...(match_value == null ? {} : { match_value }) });
const WEEK = [1, 2, 3, 4, 5].map((day) => ({ day, open: '08:00', close: '17:00' })).concat([{ day: 6, open: '08:00', close: '13:00' }]);

function build(lang) {
  const T = (id, en) => (lang === 'en' ? en : id);
  const start = { id: 'start', type: 'start', name: T('Mulai', 'Start') };
  const glob = { id: 'glob', type: 'global', name: T('Kata kunci global', 'Global keywords') };
  const cs = { id: 'cs', type: 'handoff', name: T('Hubungi CS', 'Talk to us'), body: '' };
  const kwMenu = T('menu|0|mulai', 'menu|0|start');
  const msg = (id, name, body, x = {}) => ({ id, type: 'message', name, msg_type: 'text', body, ...x });
  const ask = (id, name, body, var_name, x = {}) => ({ id, type: 'ask', name, body, var_name, ...x });
  const hi = T('Halo {{nama}}, selamat {{sapaan}} 👋', 'Hi {{nama}} 👋');
  const yes = T('1|ya|benar|ok|oke|y', '1|yes|correct|ok|y');
  const back = T('\n\nKetik *menu* untuk kembali.', '\n\nType *menu* to go back.');

  return [
    {
      id: 'cs', icon: 'headset', name: T('Layanan pelanggan + jam kerja', 'Customer service + office hours'),
      desc: T('Menu bernomor saat buka. Di luar jam kerja, bot mencatat pesan pelanggan untuk ditindaklanjuti.', 'Numbered menu while open. Outside office hours the bot takes a message for follow-up.'),
      nodes: [start, glob, { id: 'jam', type: 'hours', name: T('Jam operasional', 'Office hours'), hours: WEEK },
        msg('menu', T('Menu utama', 'Main menu'), hi + T('\n\nAda yang bisa kami bantu? Balas dengan *angka*:\n\n*1.* Info produk\n*2.* Alamat & jam buka\n*3.* Bicara dengan CS', '\n\nHow can we help? Reply with a *number*:\n\n*1.* Product info\n*2.* Address & opening hours\n*3.* Talk to us')),
        msg('produk', T('Info produk', 'Product info'), T('[Tulis info produk Anda di sini]', '[Write your product info here]') + back),
        msg('alamat', T('Alamat', 'Address'), T('📍 [ALAMAT]\n🕗 Senin-Jumat 08.00-17.00, Sabtu 08.00-13.00', '📍 [ADDRESS]\n🕗 Mon-Fri 08:00-17:00, Sat 08:00-13:00') + back),
        cs,
        ask('pesan_tutup', T('Tinggalkan pesan', 'Leave a message'), hi + T('\n\nKami sedang *tutup*. Tulis pertanyaan Anda sekarang, tim kami akan membalas saat buka 🙏', "\n\nWe are *closed* right now. Write your question and our team will reply when we're open 🙏"), 'pertanyaan'),
        { id: 'simpan', type: 'save', name: T('Simpan pertanyaan', 'Save question'), form_name: T('Pesan di luar jam kerja', 'After-hours messages'), var_value: 'pertanyaan' },
        { id: 'tutup', type: 'end', name: T('Selesai', 'Done'), body: T('Terima kasih, pesan Anda sudah kami catat dengan nomor *{{no_tiket}}* ✅', 'Thank you, your message is saved as *{{no_tiket}}* ✅') }],
      edges: [E('start', 'jam'), E('jam', 'menu', 'yes'), E('jam', 'pesan_tutup', 'no'), E('menu', 'produk', 'equals', T('1|produk|info produk', '1|product|products')), E('menu', 'alamat', 'equals', T('2|alamat|jam buka', '2|address|hours')), E('menu', 'cs', 'equals', T('3|cs|admin', '3|agent|human')),
        E('pesan_tutup', 'simpan', 'ok'), E('simpan', 'tutup'), E('glob', 'jam', 'equals', kwMenu), E('glob', 'cs', 'equals', T('admin|operator', 'agent|support'))],
    },
    {
      id: 'order', icon: 'shopping-cart', name: T('Terima pesanan', 'Take orders'),
      desc: T('Menanyakan produk, jumlah, dan alamat, mengonfirmasi, lalu menyimpan pesanan dengan nomor tiket.', 'Asks for product, quantity and address, confirms, then saves the order with a ticket number.'),
      nodes: [start, glob, msg('katalog', T('Katalog', 'Catalogue'), hi + T('\n\nIni pilihan kami:\n• [PRODUK A] - [HARGA]\n• [PRODUK B] - [HARGA]', '\n\nOur products:\n• [PRODUCT A] - [PRICE]\n• [PRODUCT B] - [PRICE]')),
        ask('q1', T('Tanya produk', 'Ask product'), T('Mau pesan produk apa?', 'Which product would you like?'), 'produk', { timeout_minutes: 30 }),
        ask('q2', T('Tanya jumlah', 'Ask quantity'), T('Berapa jumlahnya? (angka)', 'How many? (number)'), 'jumlah', { input_type: 'number', timeout_minutes: 30 }),
        ask('q3', T('Tanya alamat', 'Ask address'), T('Alamat lengkap pengirimannya di mana?', 'What is the full delivery address?'), 'alamat', { timeout_minutes: 30 }),
        msg('cek', T('Konfirmasi', 'Confirm'), T('Pesanan Anda:\n\nProduk: *{{produk}}*\nJumlah: *{{jumlah}}*\nAlamat: {{alamat}}\n\n*1.* Benar, pesan sekarang\n*2.* Ulangi dari awal', 'Your order:\n\nProduct: *{{produk}}*\nQuantity: *{{jumlah}}*\nAddress: {{alamat}}\n\n*1.* Correct, place the order\n*2.* Start over')),
        { id: 'simpan', type: 'save', name: T('Simpan pesanan', 'Save order'), form_name: T('Pesanan', 'Orders'), var_value: 'produk, jumlah, alamat' },
        { id: 'tag', type: 'label', name: T('Tandai pembeli', 'Tag as buyer'), label_op: 'add', label_name: T('Pembeli', 'Buyer') },
        { id: 'ok', type: 'end', name: T('Pesanan diterima', 'Order received'), body: T('Pesanan diterima ✅\nNomor pesanan: *{{no_tiket}}*\n\nTim kami akan mengirim total dan cara pembayaran.', 'Order received ✅\nOrder number: *{{no_tiket}}*\n\nOur team will send the total and payment details.') },
        { id: 'ingat', type: 'end', name: T('Tindak lanjut', 'Follow-up'), body: T('Kak {{nama}}, pesanannya belum selesai nih 😊 Ketik *menu* untuk memulai lagi.', "Hi {{nama}}, your order isn't finished yet 😊 Type *menu* to start again.") }],
      edges: [E('start', 'katalog'), E('katalog', 'q1', 'next'), E('q1', 'q2', 'ok'), E('q2', 'q3', 'ok'), E('q3', 'cek', 'ok'), ...['q1', 'q2', 'q3'].map((q) => E(q, 'ingat', 'timeout')), E('cek', 'simpan', 'equals', yes), E('cek', 'q1', 'equals', T('2|ulang|tidak|salah', '2|no|again|wrong')), E('simpan', 'tag'), E('tag', 'ok'), E('glob', 'katalog', 'equals', kwMenu)],
    },
    {
      id: 'booking', icon: 'calendar-check', name: T('Reservasi / janji temu', 'Booking / appointment'),
      desc: T('Mengumpulkan nama, layanan, tanggal, dan jam, lalu memberi nomor reservasi.', 'Collects name, service, date and time, then gives a booking number.'),
      nodes: [start, glob, ask('q1', T('Tanya nama', 'Ask name'), hi + T('\n\nSilakan isi reservasi. Atas nama siapa?', "\n\nLet's make a booking. What name should we use?"), 'nama_pemesan'),
        ask('q2', T('Tanya layanan', 'Ask service'), T('Layanan apa yang diinginkan?\n[DAFTAR LAYANAN]', 'Which service would you like?\n[LIST OF SERVICES]'), 'layanan'),
        ask('q3', T('Tanya tanggal', 'Ask date'), T('Untuk tanggal berapa? Contoh: 31/12/2026', 'For which date? Example: 31/12/2026'), 'tanggal_reservasi', { input_type: 'date' }),
        ask('q4', T('Tanya jam', 'Ask time'), T('Jam berapa?', 'What time?'), 'jam_reservasi'),
        { id: 'simpan', type: 'save', name: T('Simpan reservasi', 'Save booking'), form_name: T('Reservasi', 'Bookings'), var_value: 'nama_pemesan, layanan, tanggal_reservasi, jam_reservasi' },
        { id: 'ok', type: 'end', name: T('Selesai', 'Done'), body: T('Reservasi dicatat ✅\n\nNomor: *{{no_tiket}}*\nNama: {{nama_pemesan}}\nLayanan: {{layanan}}\nWaktu: {{tanggal_reservasi}} {{jam_reservasi}}\n\nTunggu konfirmasi dari kami ya 🙏', 'Booking saved ✅\n\nNumber: *{{no_tiket}}*\nName: {{nama_pemesan}}\nService: {{layanan}}\nTime: {{tanggal_reservasi}} {{jam_reservasi}}\n\nWe will confirm shortly 🙏') }, cs],
      edges: [E('start', 'q1'), E('q1', 'q2', 'ok'), E('q2', 'q3', 'ok'), E('q3', 'q4', 'ok'), E('q3', 'cs', 'fail'), E('q4', 'simpan', 'ok'), E('simpan', 'ok'), E('glob', 'q1', 'equals', kwMenu)],
    },
    {
      id: 'lead', icon: 'user-plus', name: T('Kumpulkan calon pelanggan', 'Collect leads'),
      desc: T('Mencatat kebutuhan dan email, memberi label untuk broadcast, dan menindaklanjuti yang diam.', 'Records needs and email, labels the contact for broadcasts, and follows up with silent leads.'),
      nodes: [start, ask('q1', T('Tanya kebutuhan', 'Ask need'), hi + T('\n\nBoleh tahu kebutuhannya apa?', '\n\nWhat are you looking for?'), 'kebutuhan', { timeout_minutes: 60 }),
        ask('q2', T('Tanya email', 'Ask email'), T('Kami kirimkan penawarannya. Alamat emailnya apa?', "We'll send you an offer. What is your email address?"), 'email', { input_type: 'email', timeout_minutes: 60 }),
        { id: 'tag', type: 'label', name: T('Label calon', 'Label lead'), label_op: 'add', label_name: T('Calon pelanggan', 'Lead') },
        { id: 'simpan', type: 'save', name: T('Simpan calon', 'Save lead'), form_name: T('Calon pelanggan', 'Leads'), var_value: 'kebutuhan, email' }, { ...cs, body: T('Terima kasih {{nama}} 🙏 Tim kami akan segera menghubungi Anda.', 'Thank you {{nama}} 🙏 Our team will contact you shortly.') },
        { id: 'ingat', type: 'end', name: T('Tindak lanjut', 'Follow-up'), body: T('Halo {{nama}}, masih ada yang bisa kami bantu? Balas pesan ini kapan saja 😊', 'Hi {{nama}}, can we still help? Reply any time 😊') }],
      edges: [E('start', 'q1'), E('q1', 'q2', 'ok'), E('q1', 'ingat', 'timeout'), E('q2', 'tag', 'ok'), E('q2', 'ingat', 'timeout'), E('q2', 'tag', 'fail'), E('tag', 'simpan'), E('simpan', 'cs')],
    },
    {
      id: 'complaint', icon: 'ticket-check', name: T('Keluhan + cek status tiket', 'Complaints + ticket status'),
      desc: T('Pelanggan melapor dengan foto, mendapat nomor tiket, dan bisa mengecek statusnya sendiri.', 'Customers report with a photo, get a ticket number, and can check its status themselves.'),
      nodes: [start, glob, msg('menu', T('Menu utama', 'Main menu'), hi + T('\n\n*1.* Buat keluhan baru\n*2.* Cek status tiket\n*3.* Bicara dengan CS', '\n\n*1.* New complaint\n*2.* Check ticket status\n*3.* Talk to us')),
        ask('q1', T('Isi keluhan', 'Complaint'), T('Ceritakan keluhannya dalam satu pesan ya.', 'Please describe the problem in one message.'), 'keluhan'),
        ask('q2', T('Foto bukti', 'Photo'), T('Kirim foto pendukungnya.', 'Send a supporting photo.'), 'foto', { input_type: 'media', max_try: 1 }),
        { id: 'simpan', type: 'save', name: T('Simpan keluhan', 'Save complaint'), form_name: T('Keluhan', 'Complaints'), var_value: 'keluhan, foto' },
        { id: 'ok', type: 'end', name: T('Tiket dibuat', 'Ticket created'), body: T('Keluhan diterima ✅ Nomor tiket Anda: *{{no_tiket}}*\n\nSimpan nomor ini untuk mengecek status.', 'Complaint received ✅ Your ticket number: *{{no_tiket}}*\n\nKeep it to check the status.') },
        ask('t1', T('Minta nomor tiket', 'Ask ticket number'), T('Ketik nomor tiketnya:', 'Type your ticket number:'), 'tiket_dicek'),
        { id: 'cari', type: 'lookup', name: T('Cek tiket', 'Check ticket'), var_name: 'tiket_dicek' },
        msg('ada', T('Status tiket', 'Ticket status'), T('Tiket *{{no_tiket}}*\nStatus: *{{status_tiket}}*\n{{catatan_tiket}}', 'Ticket *{{no_tiket}}*\nStatus: *{{status_tiket}}*\n{{catatan_tiket}}') + back),
        msg('kosong', T('Tidak ditemukan', 'Not found'), T('Nomor tiket itu tidak ditemukan. Periksa lagi ya.', 'That ticket number was not found. Please check it again.') + back), cs],
      edges: [E('start', 'menu'), E('menu', 'q1', 'equals', T('1|keluhan|lapor', '1|complaint|report')), E('menu', 't1', 'equals', T('2|cek|status|tiket', '2|check|status|ticket')), E('menu', 'cs', 'equals', T('3|cs|admin', '3|agent|human')),
        E('q1', 'q2', 'ok'), E('q2', 'simpan', 'ok'), E('q2', 'simpan', 'fail'), E('simpan', 'ok'), E('t1', 'cari', 'ok'), E('cari', 'ada', 'yes'), E('cari', 'kosong', 'no'), E('glob', 'menu', 'equals', kwMenu)],
    },
    {
      id: 'survey', icon: 'star', name: T('Survei kepuasan', 'Satisfaction survey'),
      desc: T('Nilai 1 sampai 5. Nilai rendah langsung diteruskan ke tim Anda.', 'Rating from 1 to 5. Low scores go straight to your team.'),
      nodes: [start, ask('q1', T('Tanya nilai', 'Ask score'), T('Halo {{nama}}, seberapa puas Anda dengan layanan kami? Balas *1* (kecewa) sampai *5* (sangat puas).', 'Hi {{nama}}, how satisfied are you with our service? Reply *1* (unhappy) to *5* (very happy).'), 'nilai', { input_type: 'number' }),
        { id: 'cek', type: 'if', name: T('Nilai 4-5?', 'Score 4-5?'), cond_join: 'and', conds: [{ field: 'var:nilai', operator: 'between', value: '4-5' }] },
        ask('q2', T('Tanya alasan', 'Ask reason'), T('Maaf atas pengalaman ini 🙏 Apa yang bisa kami perbaiki?', "We're sorry 🙏 What can we do better?"), 'masukan'),
        { id: 's1', type: 'save', name: T('Simpan nilai baik', 'Save good score'), form_name: T('Survei', 'Survey'), var_value: 'nilai' }, { id: 's2', type: 'save', name: T('Simpan masukan', 'Save feedback'), form_name: T('Survei', 'Survey'), var_value: 'nilai, masukan' },
        { id: 'ok', type: 'end', name: T('Terima kasih', 'Thanks'), body: T('Terima kasih banyak atas nilainya ⭐', 'Thank you for your rating ⭐') }, { ...cs, body: T('Terima kasih masukannya. Tim kami akan menghubungi Anda.', 'Thank you for the feedback. Our team will contact you.') }],
      edges: [E('start', 'q1'), E('q1', 'cek', 'ok'), E('cek', 's1', 'yes'), E('cek', 'q2', 'no'), E('s1', 'ok'), E('q2', 's2', 'ok'), E('s2', 'cs')],
    },
    {
      id: 'ai', icon: 'sparkles', name: T('Tanya jawab dengan AI', 'Questions answered by AI'),
      desc: T('AI menjawab dari informasi yang Anda tulis, dan menyerahkan ke CS bila perlu. Butuh model AI aktif.', 'AI answers from the information you provide and hands over when needed. Needs an active AI model.'),
      nodes: [start, glob, { id: 'ai', type: 'ai', name: T('Asisten AI', 'AI assistant'), body: hi + T('\n\nSaya {{bot}}. Silakan tanya apa saja. Ketik *admin* untuk bicara dengan tim kami.', "\n\nI'm {{bot}}. Ask me anything. Type *agent* to talk to our team."), ai_instructions: T('Jawab singkat dan ramah.', 'Answer briefly and kindly.'), ai_knowledge: T('[Tempel FAQ, harga, alamat, jam buka di sini]', '[Paste your FAQ, prices, address and hours here]'), is_fallback: true }, cs],
      edges: [E('start', 'ai'), E('glob', 'ai', 'equals', kwMenu), E('glob', 'cs', 'equals', T('admin|cs|operator', 'agent|human|support'))],
    },
  ];
}
// nama data mengikuti bahasa templat
const VAR_EN = { pertanyaan: 'question', produk: 'product', jumlah: 'quantity', alamat: 'address', nama_pemesan: 'booking_name', layanan: 'service', tanggal_reservasi: 'booking_date', jam_reservasi: 'booking_time', kebutuhan: 'need', keluhan: 'complaint', foto: 'photo', tiket_dicek: 'ticket_checked', nilai: 'score', masukan: 'feedback' };
const en = (v) => (Object.prototype.hasOwnProperty.call(VAR_EN, v) ? VAR_EN[v] : v);
function localize(n) {
  const o = { ...n };
  if (o.var_name) o.var_name = en(o.var_name);
  if (n.type === 'save' && o.var_value) o.var_value = o.var_value.split(', ').map(en).join(', ');
  if (o.body) o.body = o.body.replace(/\{\{(\w+)\}\}/g, (m, k) => `{{${en(k)}}}`);
  if (o.conds) o.conds = o.conds.map((c) => ({ ...c, field: c.field.replace(/^var:(.+)$/, (m, k) => 'var:' + en(k)) }));
  return o;
}
const list = (lang) => build(lang).map(({ id, icon, name, desc }) => ({ id, icon, name, desc }));
const get = (lang, id) => { const t = build(lang).find((x) => x.id === id); return t ? { format: 'sendwa-bot-flow', version: 1, name: t.name, nodes: lang === 'en' ? t.nodes.map(localize) : t.nodes, edges: t.edges } : null; };
module.exports = { list, get };

# SendWA

**Pembuat chatbot dan gateway WhatsApp yang dipasang di server sendiri.** Hubungkan nomor lewat QR, susun bot di kanvas, biarkan AI menjawab dari data Anda, dan kirim pesan lewat REST API.

[English](README.md) · [Perubahan](CHANGELOG.md) · [Keamanan](SECURITY.md) · [Berkontribusi](CONTRIBUTING.md)

![Bot builder](docs/img/bot.png)

> [!WARNING]
> SendWA terhubung lewat [Baileys](https://github.com/WhiskeySockets/Baileys), pustaka WhatsApp Web **tidak resmi**. Proyek ini tidak berafiliasi dengan WhatsApp atau Meta. WhatsApp bisa membatasi atau memblokir nomor yang memakainya, terutama untuk pesan massal atau pesan yang tidak diminta. Jangan dipakai untuk spam, dan jangan menghubungkan nomor yang tidak boleh hilang. Bila butuh kepastian, gunakan WhatsApp Business Platform resmi.

## Fitur

- **Pembuat bot:** 18 jenis kotak di kanvas: pesan, pertanyaan yang memeriksa dan menyimpan jawaban, jam operasional, cabang IF dan Switch, jeda, label, pembagian A/B, tiket, webhook, AI, dan pengalihan ke manusia. Mulai dari templat, uji di simulator, lihat jumlah kunjungan tiap kotak, dan kembalikan versi lama.
- **Kontak dan Data Masuk:** data pelanggan, label, dan kata berhenti langganan tersimpan per kontak. Pesanan, reservasi, dan keluhan yang dikumpulkan bot mendapat nomor tiket yang bisa dicek pelanggan.
- **AI dengan key sendiri:** OpenAI, Gemini, Claude, atau API lain yang kompatibel OpenAI, termasuk model lokal. Bila satu model gagal, model berikutnya menjawab. Jawaban bisa memakai harga atau stok terbaru dari Google Sheets.
- **Asisten alur AI:** jelaskan perubahan lewat chat, lalu tinjau usulannya sebelum disimpan.
- **Inbox tim:** CS mengambil alih dari bot, dan bot berhenti selama manusia membalas.
- **REST API dan webhook:** teks, media, tombol, list, poll, grup, status terkirim dan dibaca. Dokumentasinya ada di `/docs`, dan tersedia [node n8n](https://www.npmjs.com/package/n8n-nodes-sendwa).
- **Pengiriman lebih hati-hati:** antrean dengan jeda acak, batas per nomor, efek mengetik, dan jalur prioritas untuk OTP.
- **Banyak nomor, broadcast per label, auto reply, login dua langkah, bahasa Indonesia dan Inggris.**

Tombol dan list memakai fitur WhatsApp tidak resmi. Keduanya bisa berhenti berfungsi atau tidak tampil di sebagian HP.

## Mulai cepat dengan Docker

Butuh Docker dengan Compose.

```bash
git clone https://github.com/firmantrianhidayat-gif/sendwa.git
cd sendwa
cp .env.example .env
# ubah .env: isi DB_PASS dengan password acak yang panjang, DEFAULT_LANG=id
docker compose up -d --build
docker compose logs app      # menampilkan kode setup
```

Buka <http://localhost:3000>, masukkan kode setup, lalu buat akun admin. Setelah itu buka menu **Device**, tambah device, dan scan QR dari WhatsApp → Perangkat tertaut.

Di server, isi `APP_URL` dengan alamat `https://` dan pasang reverse proxy di depan port 3000. Contoh Nginx ada di [panduan aaPanel](docs/install-aapanel.id.md).

## Pasang tanpa Docker

- **aaPanel:** ikuti [panduan langkah demi langkah](docs/install-aapanel.id.md).
- **Manual:** butuh Node.js 20+ dan MySQL 8 atau MariaDB 10.6+. Buat database kosong, salin `.env.example` menjadi `.env` dan isi `DB_*` serta `APP_URL`, jalankan `npm ci --omit=dev`, lalu `npm start`. Tabel dibuat otomatis. Kode setup tampil di log dan tersimpan di `data/setup-code.txt`.

## Perawatan

- **Backup** database, folder `data/`, dan `public/uploads/`. Bila `data/session.secret` hilang, API key AI yang tersimpan tidak bisa dibaca lagi.
- **Update:** backup dulu, lalu `git pull && docker compose up -d --build`. Tanpa Docker: `git pull && npm ci --omit=dev`, lalu restart. Migrasi berjalan otomatis.
- **Lupa password:** `docker compose exec app node scripts/reset-password.js email@anda.com`. Tambahkan `--reset-2fa` bila aplikasi authenticator juga hilang.
- Jalankan **satu** instance saja per database, karena sesi WhatsApp berada di dalam proses aplikasi.

## Versi hosted

Tidak mau mengurus server? [sendwa.biz.id](https://sendwa.biz.id) adalah layanan siap pakai dari pengembang yang sama.

## Lisensi

Hak cipta (C) 2026 PT Arimbi Technology Indonesia. Dilisensikan di bawah [GNU AGPL-3.0](LICENSE), hanya versi 3. Bila Anda menjalankan versi modifikasi untuk orang lain lewat jaringan, Anda wajib menyediakan kode sumbernya; isi `SOURCE_URL` dengan alamatnya.

Ikon dari [Lucide](https://lucide.dev) (ISC). WhatsApp adalah merek dagang pemiliknya dan disebut di sini hanya untuk menjelaskan kompatibilitas.

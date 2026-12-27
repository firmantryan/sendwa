# Memasang SendWA di aaPanel

Butuh VPS Ubuntu dengan aaPanel, Nginx, MySQL 8 atau MariaDB 10.6+, dan domain yang sudah mengarah ke VPS (contoh: `wa.domainanda.com`).

1. **Database.** Menu **Databases → Add database**. Catat nama, user, dan password. Tidak perlu impor SQL.
2. **Unggah berkas.** Menu **Files**, buat folder `/www/wwwroot/sendwa`, unggah zip proyek, lalu **Extract**.
3. **Berkas `.env`.** Salin `.env.example` menjadi `.env`, lalu ubah:
   ```ini
   APP_URL=https://wa.domainanda.com
   DEFAULT_LANG=id
   DB_NAME=nama_database
   DB_USER=user_database
   DB_PASS=password_database
   ```
4. **Node project.** Menu **Website → Node project → Add Node project**. Pilih folder tadi, Node versi 20 atau 22, berkas start `app.js`, port `3000`, dan isi domain. Klik **Install modules**, lalu jalankan. User yang menjalankan proyek harus bisa menulis ke folder `data` dan `public/uploads`.
5. **SSL.** Buka proyek → **SSL → Let's Encrypt**, lalu aktifkan **Force HTTPS**.
6. **Nginx.** Buka proyek → **Config**. Pastikan blok `location /` memuat baris berikut (WebSocket dan ukuran unggahan):
   ```nginx
   proxy_http_version 1.1;
   proxy_set_header Upgrade $http_upgrade;
   proxy_set_header Connection "upgrade";
   proxy_set_header Host $host;
   proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
   proxy_set_header X-Forwarded-Proto $scheme;
   client_max_body_size 25m;
   ```
7. **Setup.** Lewat **Files**, buka `data/setup-code.txt` dan salin kodenya. Buka `https://wa.domainanda.com`, masukkan kode itu, lalu buat akun admin.
8. **Tutup port 3000** di menu **Security**, supaya aplikasi hanya bisa dibuka lewat Nginx.

## Update

Backup database dan folder `data`, unggah zip versi baru, **Extract** dan timpa, klik **Install modules**, lalu **Restart**. Jangan menghapus `.env`, `data`, atau `public/uploads`.

## Bila ada masalah

- Buka `https://wa.domainanda.com/healthz`. Hasil normal berisi `"ok": true`.
- Lihat **Node project → Log**. Baris yang diawali `[db]` menjelaskan masalah koneksi database.
- QR tidak muncul atau status tidak berubah otomatis: periksa baris `Upgrade` dan `Connection` pada langkah 6.

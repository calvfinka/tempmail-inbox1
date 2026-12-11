# GoWithDME Temp Mail

Email sementara di `mail.gowithdme.com`. Cloudflare Email Routing mengirim email masuk ke Worker `tempmail-inbox1`,
yang menyimpannya di KV (`TEMPMAIL_KV`) dan memberi kategori: **Kode**, **Verifikasi**, **Promo**, **Lainnya**.

## Cara kerja isi email
Email mentah diurai di Worker (`src/mime.ts`, tanpa dependensi) sebelum disimpan: header MIME, multipart bersarang, base64 / quoted-printable,
charset, nama lampiran, dan hasil DKIM / SPF / DMARC. KV menyimpan dua hal terpisah supaya daftar ringan:
- `inbox:<alamat>`: daftar ringan (pengirim, subjek, kategori, kode OTP, cuplikan).
- `msg:<alamat>:<id>`: isi lengkap (teks, HTML, tautan, lampiran). Teks dibatasi `isi pesan` KB, HTML 4x batas itu.

API publik: `GET /api/inbox`, `GET /api/message?id=`, `POST /api/delete?id=`, `POST /api/clear`. Pesan format lama tetap terbaca (diurai saat dibaca).
HTML email tampil di iframe `sandbox` tanpa skrip dengan CSP ketat; gambar jarak jauh diblokir sampai pengguna menekan **Show images**.

## Bagian
- `src/index.ts`: Worker. `email()` menyimpan pesan; `fetch()` melayani `/api/inbox`, `/api/clear` (publik) dan `POST /admin` (khusus Pemilik).
- `public/` (salinan di `frontend/`): halaman web. Satu panel dengan filter kategori, kode OTP satu ketukan, meter batas.
- Panel admin (repo admin): menu **Temp Mail** (`js/admin-tempmail.js`): ringkasan, kotak masuk aktif, batas dan daftar blokir.

## Batas (diatur dari panel admin, disimpan di KV `cfg:settings`)
Pesan per alamat (1-50, bawaan 20), hapus otomatis (1-72 jam, bawaan 24), isi pesan (5-100 KB, bawaan 30),
daftar pengirim diblokir, nama alamat terlarang, saklar layanan.

## Keamanan admin
`POST /admin` hanya menerima Origin `https://admin.gowithdme.com` dan token Supabase milik Pemilik
(diperiksa lewat RPC `email_notif_get`, sama seperti Worker `gwm-mail`). Admin hanya melihat metadata, bukan isi pesan.

## Deploy
```sh
npm install
npm test
npx wrangler deploy
```
Email Routing: Cloudflare dashboard > Email Routing > Catch-all > Send to a Worker > `tempmail-inbox1`.

## Lampiran
Lampiran base64 sampai 1 MB per berkas (maks. 5 berkas, total sekitar 2 MB per email) disimpan di KV dengan kunci `att:<alamat>:<id>:<k>` dan TTL sama dengan pesannya. Unduh lewat `GET /api/attachment?email=&id=&k=`; selalu dikirim sebagai `application/octet-stream` + `attachment` + `nosniff`. Lampiran yang lebih besar hanya didaftar.

## Polling
`app.js` memeriksa kotak masuk secara adaptif: tiap ~10 detik selama 3 menit sejak aktivitas terakhir atau email baru, ~20 detik sampai menit ke-10, ~45 detik sampai menit ke-20, lalu berhenti (tekan Refresh atau sentuh halaman untuk lanjut). Tab yang tersembunyi tetap memeriksa tiap ~30 detik selama notifikasi aktif, tetapi hanya 10 menit sejak aktivitas terakhir (`T_HIDDEN`); setelah itu berhenti dan langsung memeriksa saat tab dibuka lagi (peramban HP biasanya membekukan tab di latar belakang, jadi ini terutama berguna di desktop). Saat gagal, jeda naik bertahap sampai 60 detik. Konstanta ada di bagian atas `public/app.js` (`POLL`, `T_FAST`, `T_MID`, `T_STOP`).

## Pembatas laju (rate limiting)
Binding `ratelimits` di `wrangler.jsonc` (batas dihitung per lokasi Cloudflare, per 60 detik):

| Binding | Batas | Kunci | Dipakai untuk |
|---|---|---|---|
| `RL_IP` | 120 | IP | semua `/api/*` dan `/admin` |
| `RL_ADDR` | 60 | alamat email | baca kotak, pesan, lampiran |
| `RL_WRITE` | 20 | IP | `POST` hapus / kosongkan |
| `RL_MAIL` | 30 | alamat penerima | email masuk (ditolak dengan pesan, tidak disimpan) |

Bila terlampaui, API membalas `429` dengan header `Retry-After: 30`, dan `app.js` memperlambat polling. Bila binding tidak ada atau error, permintaan diizinkan (fail open). Angka bisa diubah di `wrangler.jsonc`.

## Notifikasi email baru
Tombol **Alerts** (disimpan di `localStorage`, kunci `tm_alert_v1`) mengatur bunyi dua nada pendek (WebAudio, tanpa berkas suara) dan getar (`navigator.vibrate`, hanya di peramban yang mendukung). Bunyi baru aktif setelah pengguna menyentuh halaman sekali (aturan autoplay peramban). Jumlah email belum dibaca tampil di judul tab: `(2) Temp Mail ...`.

## Beberapa domain email

`MAIL_DOMAIN` adalah domain utama; `MAIL_DOMAINS` (di `wrangler.jsonc`) adalah daftar lengkap dipisah koma. Halaman mengambil daftar dari `GET /api/config`; bila lebih dari satu domain, dialog **Change** menampilkan pilihan domain. Worker menolak (`setReject`) email ke domain yang tidak terdaftar.

Menambah domain baru:
1. Tambahkan domain ke Cloudflare, lalu aktifkan Email Routing (rekaman MX/SPF/DKIM dibuat Cloudflare).
2. Atur **catch-all** ke Worker `tempmail-inbox1`.
3. Tambahkan domain ke `MAIL_DOMAINS`, lalu `npx wrangler deploy`.
4. Kirim email uji dari Gmail ke alamat di domain baru.

## Kode QR, PWA, dan bahasa
- **QR:** `public/qr.js` (tanpa dependensi, mode byte, koreksi galat M, versi 1-10) menggambar alamat ke `<canvas>` di peramban. Tombol **QR code** membuka dialog dengan tombol simpan gambar. Alamat tidak dikirim ke layanan luar.
- **PWA:** `manifest.json`, ikon `icon-*.png` / `apple-touch-icon.png`, dan `sw.js`. Service worker hanya menyimpan kerangka halaman (HTML, CSS, JS, ikon); `/api/*` dan `/admin` tidak pernah disimpan. Naikkan `VER` di `sw.js` bila ingin memaksa pembaruan cache. Pendaftaran hanya di domain sendiri (bukan saat `ORIGIN` mengarah ke workers.dev luar). Tombol **Install app** muncul bila peramban mendukung.
- **Bahasa:** `public/i18n.js` berisi kamus `en`, `id`, `es`, `pt`, `hi`. Teks statis memakai atribut `data-i18n` / `data-i18n-ph` / `data-i18n-aria` / `data-i18n-title`; teks dinamis di `app.js` memakai `T("kunci", {var})`. Pilihan disimpan di `localStorage` (`tm_lang_v1`), bawaan mengikuti bahasa peramban. Menambah bahasa: salin blok `D.en`, terjemahkan, daftarkan di `LANGS`. Halaman Guides, About, dan Privacy masih berbahasa Inggris (plus satu panduan bahasa Indonesia).

## Tema (terang / gelap)
Halaman selalu dibuka dalam mode **terang**; mode gelap hanya aktif bila pengguna menekan tombol bulan/matahari di header (tidak mengikuti pengaturan sistem). Pilihan disimpan di `localStorage` (`tm_theme_v1`) oleh `public/theme.js`, yang dimuat di semua halaman (termasuk Guides, About, Privacy). Warna gelap ada di blok `:root[data-theme="dark"]` pada `style.css`; pratinjau email di mode gelap diredupkan dengan `filter` agar tidak menyilaukan. Header (brand, tombol tema, menu hamburger, navigasi) kini sama di semua halaman.

## Langkah awal dan salin kode dari daftar
- `#steps` (3 langkah: salin, tempel, kode muncul) tampil di atas kartu alamat hanya saat kotak masuk kosong; hilang otomatis begitu email masuk. Teks lewat kunci i18n `step1`-`step3` (5 bahasa).
- Pill kode OTP di daftar email bisa diketuk untuk langsung menyalin (tanpa membuka email); kunci i18n `pill_tip`.

## Tata letak ala Proton Mail / iCloud
Halaman utama memakai tiga panel yang mengisi layar: **menu samping** (alamat + Copy, pilihan domain, folder Inbox / Codes / Verify / Promo / Other dengan jumlah, alat: New address, Change, Alerts, QR code, Install, Clear, dan meter batas), **daftar email** (dikelompokkan Today / Yesterday / Earlier, cari, tombol refresh) dan **panel baca** (bilah alat sticky: email lebih baru / lebih lama, tandai belum dibaca, hapus).
- Lebar >= 1100 px: tiga panel. 860-1099 px: menu samping menjadi laci (ikon panel di kepala daftar) dan daftar + panel baca berdampingan. < 860 px: satu panel; membuka email menutupi daftar (tombol Back). Alamat selalu tampil di atas daftar saat menu samping tertutup.
- Pintasan papan ketik (desktop): `j` / `k` atau panah bawah / atas = email berikutnya / sebelumnya, `u` = tandai belum dibaca, `Delete` atau `#` = hapus, `/` = cari, `Esc` = kembali / tutup laci.
- Semua id elemen yang dipakai `app.js` dipertahankan; teks baru memakai kunci i18n `f_inbox`, `f_tools`, `f_new`, `g_today`, `g_yday`, `g_older`, `mark_unread`, `prev_mail`, `next_mail`, `side_aria`, `filter_aria`, `t_unread`, `unread_n` (5 bahasa).
- Naikkan `VER` di `sw.js` (sekarang `tm-shell-v4`) setiap kali berkas tampilan berubah agar cache PWA ikut diperbarui.

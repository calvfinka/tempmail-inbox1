# GoWithDME Temp Mail

Email sementara di `mail.gowithdme.com`. Cloudflare Email Routing mengirim email masuk ke Worker `tempmail-inbox1`,
yang menyimpannya di KV (`TEMPMAIL_KV`) dan memberi kategori: **Kode**, **Verifikasi**, **Promo**, **Lainnya**.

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

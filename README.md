# Ruang Baca

Perpustakaan media dalam Bahasa Melayu: galeri gambar, pemain audio dan dokumen PDF. Pengguna boleh mendaftar, memuat naik, memberi like dan komen. Pemilik boleh memadam muat naik sendiri; superadmin boleh mengurus semua kandungan.

## Keperluan

- Node.js 20 atau lebih baharu
- Akaun Cloudflare dengan Workers dan R2
- Pangkalan data Neon PostgreSQL

## Persediaan pangkalan data

1. Cipta pangkalan data di Neon.
2. Buka **SQL Editor** Neon dan jalankan keseluruhan kandungan `schema.sql`.
3. Simpan connection string Neon. Jangan masukkan rahsia ke GitHub.

## Persediaan Cloudflare

1. Pastikan bucket R2 bernama `media-library` wujud, atau tukar `bucket_name` di `wrangler.toml`.
2. Salin `.dev.vars.example` kepada `.dev.vars` dan isikan `DATABASE_URL`, `ADMIN_EMAIL` dan `ADMIN_SETUP_KEY` sendiri. Dalam PowerShell:

   ```powershell
   Copy-Item .dev.vars.example .dev.vars
   ```

3. Pasang pakej dan mulakan pelayan:

   ```powershell
   npm.cmd install
   npm.cmd run dev
   ```

4. Daftar akaun superadmin menggunakan e-mel yang sama dengan `ADMIN_EMAIL` dan nilai `ADMIN_SETUP_KEY`.
5. Tetapkan rahsia untuk produksi, cipta bucket R2 jika belum wujud, dan lancarkan:

   ```powershell
   npx.cmd wrangler r2 bucket create media-library
   npx.cmd wrangler secret put DATABASE_URL
   npx.cmd wrangler secret put ADMIN_EMAIL
   npx.cmd wrangler secret put ADMIN_SETUP_KEY
   npm.cmd run deploy
   ```

   `wrangler secret put` akan meminta nilai secara interaktif. Selepas akaun superadmin berjaya dibuat, buang `ADMIN_SETUP_KEY` daripada `.dev.vars` dan rahsia Worker:

   ```powershell
   npx.cmd wrangler secret delete ADMIN_SETUP_KEY
   ```

   `APP_ENV` boleh ditetapkan sebagai variable Worker bernilai `production`. Cookie sesi sentiasa menggunakan `HttpOnly`, `SameSite=Lax` dan `Secure`.

## GitHub

Sebelum push, cipta repositori GitHub dan sambungkan remote:

```sh
git init
git add .
git commit -m "Build Ruang Baca media library"
git branch -M main
git remote add origin https://github.com/USERNAME/REPOSITORY.git
git push -u origin main
```

Jangan commit `.dev.vars`, connection string Neon atau token Cloudflare.

## Had dan akses kandungan

- Jenis kandungan yang disokong: JPG, PNG, GIF, WebP, MP3, WAV, OGG, WebM, M4A dan PDF.
- Saiz maksimum setiap muat naik: 25 MiB.
- Fail disimpan dalam bucket R2 peribadi dan dihantar melalui Worker; fail tidak memerlukan URL bucket awam.
- Pendaftaran umum dibuka. Akaun superadmin pertama hanya boleh dibuat dengan gabungan `ADMIN_EMAIL` dan `ADMIN_SETUP_KEY` pada server.

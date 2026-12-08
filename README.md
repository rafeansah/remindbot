# Tugas Kuliah

```
tugas-kuliah/
  public/            Frontend (Cloudflare Pages)
    index.html
    app.js
    config.js        Isi API_BASE dengan URL Worker
  worker/            Cloudflare Worker
    src/index.js
    wrangler.toml
  gas/Code.gs        Google Apps Script (penyimpanan di Google Sheets + pengingat Telegram)
```

Alur: Browser -> Worker (`/api/...`) -> Google Apps Script -> Google Sheets.

## 1. Google Apps Script
1. Buat Google Sheet baru, lalu buka Extensions > Apps Script dan tempel isi `gas/Code.gs`.
2. Project Settings: atur Time zone ke `Asia/Jakarta`, lalu di Script Properties tambahkan `API_SECRET` (string acak panjang) dan `BOT_TOKEN` (dari @BotFather).
3. Deploy > New deployment > Web app. Execute as: Me, Who has access: Anyone. Salin URL `/exec`.
4. Untuk pengingat: Triggers > Add trigger > `sendReminders`, Time-driven, Hour timer, setiap 1 jam.
5. Chat ID: kirim pesan ke bot Anda, lalu buka `https://api.telegram.org/bot<TOKEN>/getUpdates` dan ambil `chat.id`.

## 2. Worker
```bash
cd worker
npx wrangler login
# ubah ALLOWED_ORIGIN di wrangler.toml menjadi domain Pages Anda
npx wrangler secret put GAS_WEBAPP_URL   # URL /exec dari langkah 1
npx wrangler secret put API_SECRET       # nilai yang sama dengan di Script Properties
npx wrangler deploy
```
Catat URL Worker (`https://tugas-kuliah-api.<akun>.workers.dev`). Uji: `curl <URL>/api/tasks`.

## 3. Frontend (Cloudflare Pages)
1. Ubah `API_BASE` di `public/config.js` menjadi URL Worker.
2. Lewat CLI: `npx wrangler pages deploy public --project-name tugas-kuliah`.
   Atau lewat dashboard: Workers & Pages > Create > Pages > Upload assets (unggah folder `public`), atau hubungkan repo Git dengan Build command kosong dan Output directory `public`.
3. Pastikan domain Pages sama dengan `ALLOWED_ORIGIN`, lalu `npx wrangler deploy` ulang jika diubah.

## Catatan
- Aplikasi dirancang untuk satu pengguna (satu Sheet). `API_SECRET` hanya ada di Worker dan GAS, tidak pernah dikirim ke browser.
- Setelah mengubah kode GAS, buat New version pada deployment agar perubahan berlaku.

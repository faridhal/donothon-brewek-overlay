# Donothon Brewek

Overlay subathon/donothon untuk Sociabuzz:

- **Timer**: setiap donate menambah waktu (linear, mis. Rp1.000 = +1 menit).
- **Brewek**: setiap kelipatan nominal minimum = 1 booster pack. Isi pack 1 kartu dengan rarity acak
  (peluang % bisa diatur) yang memberi **bonus waktu** tambahan.
- Dua overlay terpisah (timer & Brewek) + dashboard pengaturan.
- Donasi masuk lewat **webhook Sociabuzz**.

## Menjalankan (1 klik)

**Pilihan A: `DonothonBrewek.exe` (tanpa install Node.js)**

1. Build sekali di PC developer: `npm install` lalu `npm run build:exe` → hasilnya `dist/DonothonBrewek.exe`.
2. Pindahkan exe ke folder sendiri, mis. `D:\Donothon\`. Saat pertama dijalankan, app membuat `.env`,
   `config.json`, dan folder `data/` di samping exe (semua pengaturan & riwayat tersimpan di situ).
3. Double-click exe → server jalan, dashboard terbuka otomatis di browser.

**Pilihan B: `start.bat` (butuh Node.js 18+)**

Double-click `start.bat` di folder project. Pertama kali akan menjalankan `npm install` otomatis.

Tutup jendela hitamnya untuk mematikan app (tunnel yang dijalankan app ikut mati).

**Biar otomatis jalan saat PC menyala (opsional):** tekan `Win+R`, ketik `shell:startup`, lalu taruh
*shortcut* exe / bat di folder itu.

Untuk development: `npm install` lalu `npm start`.

| Halaman | URL |
| --- | --- |
| Dashboard | http://localhost:3000/control.html |
| Overlay timer | http://localhost:3000/overlay-timer.html |
| Overlay Brewek (OBS 640×740 × scale) | http://localhost:3000/overlay-brewek.html |
| Webhook | `POST /webhook/sociabuzz` |

Di OBS: tambah **Browser Source** dengan URL di atas. Paling mudah lewat dashboard → **Overlay OBS**: atur tampilan,
lalu salin URL (parameter sudah terisi) dan ukuran Browser Source yang dihitung dari tampilan sebenarnya
(timer di-ukur otomatis sesuai ukuran font/judul, sudah termasuk ruang untuk glow & animasi alert). Untuk overlay Brewek centang
**Control audio via OBS** supaya efek suaranya keluar (atau `?sound=0` untuk mematikan).

## Membuka webhook ke internet (Cloudflare Tunnel)

Sociabuzz harus bisa mengirim request ke PC kamu. Cara termudah tanpa VPS:

Install `cloudflared` dulu: `winget install --id Cloudflare.cloudflared` (atau taruh `cloudflared.exe`
di samping `DonothonBrewek.exe`). App bisa menjalankan tunnel **otomatis** sesuai isi `.env`:

| Isi `.env` | Hasil |
| --- | --- |
| `TUNNEL_TOKEN=eyJ...` | **Named tunnel** dengan URL tetap (disarankan). Buat di Cloudflare **Zero Trust → Networks → Tunnels → Create tunnel**, salin token dari perintah install-nya, atur *Public Hostname* ke `http://localhost:3000`. Isi kolom **URL publik** di dashboard dengan domainmu, pasang URL webhook di Sociabuzz **sekali saja**. |
| `TUNNEL=quick` | **Quick tunnel** `xxxx.trycloudflare.com`, tanpa akun/domain. URL **berganti setiap app dijalankan**, jadi URL webhook di Sociabuzz harus diganti tiap kali. Dashboard otomatis menampilkan URL webhook yang baru. |
| keduanya kosong | App tidak menjalankan tunnel (mis. cloudflared sudah dipasang sebagai Windows service, atau dijalankan manual dengan `cloudflared tunnel --url http://localhost:3000`). |

Status tunnel tampil di dashboard (bagian Webhook Sociabuzz) dan di jendela app.

> **Keamanan:** tunnel membuat seluruh server bisa dibuka dari internet. Tanpa `ADMIN_PASSWORD`,
> dashboard & API pengaturan otomatis **ditolak** kalau dibuka lewat tunnel (hanya bisa dari PC ini).
> Kalau mau buka dashboard dari HP/PC lain, buat file `.env` (lihat `.env.example`) dan isi `ADMIN_PASSWORD`.

## Setting di Sociabuzz

1. Login Sociabuzz → **TRIBE → Integrations → Webhook**.
2. Isi **Webhook URL** dengan URL yang ditampilkan dashboard, mis. `https://xxxx.trycloudflare.com/webhook/sociabuzz`.
3. Salin **token webhook** dari Sociabuzz ke dashboard → *Token webhook* → Simpan.
4. Aktifkan webhook, lalu tekan **Test Notifikasi**.
5. Cek dashboard: status "Webhook OK" muncul di atas, dan **Lihat payload terakhir** menampilkan isi mentahnya.

Catatan soal format webhook Sociabuzz (tidak ada dokumentasi resmi publik, ini dari integrasi pihak ketiga):

- Body JSON: `id, amount, currency, amount_settled, currency_settled, supporter, email_supporter, message, created_at, …`
- Token dikirim di header `sb-webhook-token`. Server juga mengecek beberapa nama header/field lain,
  dan mencatat lewat mana token cocok ("token via …" di dashboard).
- `id` sama untuk setiap Test Notifikasi, jadi duplikat dicek dari sidik jari isi donasi.
- Donasi non-IDR: waktu dihitung dari `amount_settled` kalau `currency_settled` = IDR. Kalau tidak ada
  nilai IDR, donasi hanya dicatat dan tidak menambah waktu.
- Test Notifikasi (pesan "Ini hanya test notifikasi") **tidak menambah waktu** kecuali dicentang di dashboard.
  Animasi Brewek tetap diputar dengan label TEST.
- Semua payload mentah dicatat di `data/raw-webhooks.log` (token disembunyikan). Kalau ternyata format
  asli berbeda, sesuaikan `src/sociabuzz.js`.

## Cara hitung

```
waktu dasar = floor(nominal / unitAmount) × unitSeconds      (0 kalau nominal < minimal donasi)
jumlah pack = min(floor(nominal / minimal per pack), maks pack)
bonus       = jumlah bonus semua kartu (rarity di-roll per pack sesuai peluang %)
```

Contoh default: Rp60.000, minimal pack Rp20.000 → +60:00 waktu dasar + 3 pack.

Waktu dasar langsung masuk saat donasi diterima. Bonus tiap kartu masuk **tepat saat kartu terbuka** di
animasi. Antrean dan hasil kartu ditentukan server, jadi bonus tetap masuk walau overlay Brewek tidak
dibuka, dan tidak terhitung dua kali kalau server restart di tengah animasi.

Urutan tiap pack: **pack masuk → build-up** (pack bergetar makin kencang, cahaya membesar, musik menegangkan) **→
sobek** (guncangan) **→ kartu keluar** (flash + cincin warna rarity). Semua durasi bisa diatur di dashboard
(build-up 0 = dimatikan).

### Kalau PC mati / listrik padam saat event

- Antrean Brewek tersimpan otomatis di `data/state.json`. Setelah app dijalankan lagi, pack yang belum selesai
  diputar ulang dan bonus kartu yang sudah terbuka **tidak** dihitung dua kali.
- Kalau event-nya hilang (mis. webhook masuk saat app mati), pakai panel **Buka booster pack manual** di dashboard:
  isi nama, jumlah pack, rarity (acak atau pilih), lalu **Buka pack**. Ini hanya menambah pack + bonus kartu,
  tanpa waktu dasar. Kalau donasinya juga belum masuk sama sekali, pakai **Simulasi donasi** dengan nominal aslinya.

### Opening "Will I get lucky? Or will I get wrecked?"

Setiap event Brewek dibuka dengan opening **sekali per donasi** (donasi 3 pack = 1× opening), lalu pack jatuh dari atas
satu per satu. Atur di dashboard → **Brewek → Opening**: durasi (0 = mati), teks (baris 1 | baris 2; kata terakhir
baris 1 emas, baris 2 merah), subjudul (`{name}`, `{packs}`), dan suara bawaan (Nyanyi / Fanfare / Arcade / mati).
Waktu bonus kartu ikut mundur sesuai durasi opening, jadi tetap sinkron dengan animasi.

Suara bawaan disintesis di browser: melodinya mengikuti suku kata teks, tapi tidak bisa mengucapkan kata.
Untuk suara yang benar-benar menyanyikan lirik, upload file MP3/WAV/OGG sendiri (≤5 MB), lalu klik
**Samakan durasi dengan audio**. Cara membuatnya:
- **Suno / Udio**: style `playful sing-song taunt melody, solo cheerful voice, a cappella with light ukulele pluck, short TikTok jingle`,
  lirik `Will I get lucky~ / or will I get wrecked?`. Potong ±3 detik (Audacity/CapCut). Untuk stream yang dimonetisasi,
  pakai paket berbayar (lisensi komersial).
- **ElevenLabs Music**: bisa langsung menghasilkan klip pendek.
- **Gratis**: rekam suara sendiri + autotune (mis. plugin Graillon).

### Akumulasi donasi per email

Donasi kecil dari **email yang sama** dijumlahkan sampai cukup untuk 1 pack, supaya adil untuk yang donate
kecil-kecil. Contoh minimal per pack Rp50.000: 5× donasi Rp10.000 dengan email sama = pack terbuka di donasi ke-5.
Sisa di bawah minimal dibawa ke donasi berikutnya; kelebihan di atas "maks pack per donasi" tetap hangus.
Donasi tanpa email dan Test Notifikasi tidak diakumulasi. Bisa dimatikan di dashboard → **Donatur**, yang juga
menampilkan riwayat & progress per email (email tidak pernah dikirim ke overlay). Data donatur ikut terhapus
saat **Reset semua**.

Efek animasi mengikuti kelangkaan: peluang ≤ 15% dapat kilau holo + partikel lebih banyak, peluang ≤ 5%
dapat layar bergetar + teks besar "LEGENDARY!". Rarity dengan **peluang terkecil** dapat efek & suara khusus
paling megah (fanfare brass, timpani, crash, flash berlapis).

## Kustomisasi overlay (query string)

Timer: `?size=96&color=%23ffffff&font=Poppins&label=DONOTHON&caps=JAM,MENIT,DETIK&alertMs=5000&bonus=0&alerts=0&hours=3`
(`hours=3` menyiapkan ruang untuk jam 3 digit supaya ukuran tidak berubah setelah 100 jam)

Brewek: `?scale=0.8&sound=0&volume=0.5&packA=%23ff4d6d&packB=%237a2cff&font=Bangers`

`font` bisa diisi nama font apa saja dari [Google Fonts](https://fonts.google.com) (dimuat otomatis, spasi ditulis
`+` atau `%20`, mis. `?font=Bebas+Neue`) atau nama font yang ter-install di PC (mis. `?font=Impact`).

Gambar pack & kartu bisa diupload dari dashboard (disarankan rasio pack 250×360, kartu ±218×200 untuk area gambar).

## Data

- `config.json`: pengaturan (termasuk token webhook, jangan dibagikan).
- `data/state.json`: timer, statistik, riwayat, antrean Brewek, data donatur per email.
- `data/raw-webhooks.log`: payload webhook mentah.
- `data/uploads/`: gambar yang diupload.

## Tes

```powershell
npm test
```

# Review sistem ticketing tim Intinya Care (ticketing.midory.id)

Tanggal: 2026-12-01. Dilihat lewat akun admin yang dibagikan ke kita, **hanya baca**. Tidak ada
data yang dibuat, diubah, atau dikirim: form "Buat Jadwal Visit" dan "Edit kunjungan" hanya dibuka
lalu ditutup dengan Batal, dan pilihan "Kunjungan teknisi (on-site)" di form publik dikembalikan
ke bawaannya tanpa dikirim. Kredensial dan data customer mereka sengaja tidak dicatat di sini.

Konteks bisnis mereka berbeda: distributor/service center resmi beberapa brand peralatan rumah
(Levoit, Kingsmith, Notale, dll.), satu service center, sekitar 4.700 tiket. Jadi tidak semua cocok
ditiru apa adanya.

---

## 1. Fitur Visit (Kunjungan / Home Service) — fokus utama

Menu: **Repair Management → Kunjungan (Visit/Home)** (`/admin/visits`).

### 1.1 Alur yang terlihat

```
Customer isi form publik            Admin buat manual
(Metode: Kunjungan teknisi)   atau  ("Buat Jadwal Visit")
            │                               │
            └──────────► Visit ◄────────────┘   (boleh tertaut ke tiket, boleh tidak)
                          │
   Terjadwal → Check-in → Sedang Kunjungan → Check-out → Selesai
                                                       └→ Dibatalkan (dari mana saja)
                          │
          Surat Tugas (PDF bernomor) · bukti lokasi + foto · survei customer
```

1. **Asal visit ada dua.**
   - Dari **form publik** (`/submit`, tanpa login): customer memilih *Metode Penyerahan Unit* →
     "Kunjungan teknisi (on-site)", memilih cabang, dan mengisi *Rencana Tanggal Kunjungan
     Teknisi*. Visit yang lahir dari sini diberi catatan internal otomatis "Visit dibuat dari
     public intake" dan tertaut ke tiketnya.
   - Dari **admin**, lewat tombol "Buat Jadwal Visit".
2. **Form jadwal** (modal): referensi tiket (opsional; daftar tiket yang ada), nama, WhatsApp,
   alamat kunjungan, model produk dari katalog, tanggal, **slot jam tetap** (Pagi 09–11, Siang
   11–13, Sore 14–16, Petang 16–18 WIB), teknisi ("Tugaskan nanti" boleh), keluhan, estimasi
   biaya, dan catatan internal.
3. **Daftar visit**: kolom jadwal, customer & lokasi, unit & keluhan, tiket, work order, teknisi,
   estimasi biaya, dan status. Bisa difilter per status dan teknisi, dicari (nama, telepon, brand,
   alamat), dan di-export ke CSV.
4. **Status visit**: Terjadwal → Check-in → Sedang Kunjungan → Check-out → Selesai, atau
   Dibatalkan. Status diubah lewat dropdown di form edit.
5. **Form edit = laporan hasil kunjungan.** Isinya empat bagian:
   - *Jadwal & Penugasan* — tanggal, slot, teknisi, status.
   - *Customer & Lokasi*.
   - *Unit & Keluhan* — kalau unit belum tertaut ke katalog, form menyarankan untuk menautkannya.
   - *Tindakan, Biaya & Catatan* — estimasi biaya, **tindakan teknisi**, **part diganti** (dari
     katalog sparepart, dengan catatan bahwa pengeluaran stok tetap lewat alur gudang di
     tiket/work order), dan catatan internal.
   - *Bukti lapangan teknisi* — tombol **Simpan lokasi check-in**, **Simpan lokasi check-out**
     (GPS dari browser), dan **Foto unit / hasil kerja**, dengan peringatan "jangan unggah wajah
     customer tanpa persetujuan".
   - Tombol **Kirim ulang survei customer**.
6. **Surat Tugas Visit** (`/admin/visits/{id}/assignment-letter`): surat resmi siap cetak/PDF,
   dengan kop perusahaan, nomor surat berformat (`207/INT/AST/STK/XI/2026`), pemberi tugas
   (supervisor), teknisi yang ditugaskan, data customer, unit, kerusakan, jadwal, dan dua kolom
   tanda tangan (pemberi tugas, dan customer "Mengetahui"). Nomor dan pemberi tugas **disimpan**,
   jadi kalau dicetak ulang hasilnya sama.

### 1.2 Yang bagus dan layak kita ambil

| Fitur | Kenapa berguna untuk kita |
|---|---|
| Visit sebagai **record sendiri** yang boleh tertaut ke tiket | Jadwal datang (kapan, ke mana, siapa) terpisah dari pengerjaan (status tiket, biaya, poin). Ini sejalan dengan prinsip BL37 "pengajuan bukan tiket". |
| **Slot jam tetap** | Lebih mudah dijadwalkan dan dikomunikasikan daripada jam bebas. |
| **Check-in / check-out dengan lokasi + foto** | Bukti teknisi benar-benar datang. Juga dasar menghitung lama kunjungan dan biaya akomodasi. |
| **Surat tugas bernomor** | Teknisi punya identitas resmi waktu masuk rumah atau kantor customer, dan customer ikut tanda tangan. Cocok untuk klien perusahaan/warnet (`DeviceType` `Company`, `Internet_Cafe`). |
| **Part diganti dicatat di visit, stok tetap lewat gudang** | Sama dengan aturan kita: part masuk lewat Rincian Biaya, bukan diketik dua kali. |
| Filter status/teknisi + export CSV | Sudah jadi pola kita (DataTable, FilterBar, xlsx). |

### 1.3 Yang sebaiknya tidak ditiru

- **Status diubah lewat dropdown bebas.** Admin bisa melompat dari Terjadwal langsung ke Selesai
  tanpa check-in. Ini bentuk yang sama dengan BL7/BL40 di sistem kita. Kalau kita buat, check-in
  dan check-out sebaiknya berupa tombol berurutan, dan "Selesai" mensyaratkan check-out + foto.
- **Tidak ada pengecekan bentrok** yang terlihat: dua visit di slot yang sama untuk teknisi yang
  sama tidak ditandai. Kita punya jadwal kerja dan libur teknisi (LB1–LB4), jadi bentrok, libur,
  dan cuti bisa diperingatkan.
- **Lokasi check-in tanpa peta dan tanpa jarak** ke alamat customer. Cukup simpan koordinat dulu.
- **Halaman lacak publik memakai nomor tiket berurutan** (`/track?number=…`, contoh "1002").
  Ini persis celah yang kita tutup di BL21: nomor berurutan bisa ditebak satu per satu. Pertahankan
  token kita.
- Visit yang dibuat dari public intake ada yang masih "Belum Ditugaskan" dan "Terjadwal" padahal
  tanggalnya sudah lewat berminggu-minggu. Tidak ada antrean "lewat jadwal". Di kita, ini bisa masuk
  pola Tindak Lanjut (KT6).

### 1.4 Usulan bentuk di sistem kita (belum dikerjakan)

Menyambung **BL37** (`docs/plan-pengajuan-servis.md`, mode "Teknisi datang"):

- Model `Visit`: toko, tiket (nullable), teknisi, tanggal, slot, alamat, keluhan, status,
  `checked_in_at/lat/lng`, `checked_out_at/lat/lng`, `letter_number`, `letter_issued_by`, catatan.
  Foto disimpan sebagai `TicketAttachment` dengan kind baru (`visit_photo`), atau tabel foto
  sendiri kalau visitnya tanpa tiket.
- Halaman staf **Tiket → Kunjungan** (dibuka lewat capability `page_visits`): daftar, filter, dan
  export, dengan scope per toko seperti halaman lain.
- Teknisi (di HP): kartu "Kunjungan hari ini" di dashboard dengan tombol **Check-in**, foto,
  **Check-out**, dan tombol WhatsApp ke customer ("teknisi sedang menuju").
- Biaya akomodasi masuk sebagai satu baris Jasa di Rincian Biaya, memakai kode Accurate
  `2507000017 AKOMODASI SERVICE` yang sudah ada.
- Surat tugas: halaman cetak seperti `/faktur`, selalu tema terang, nomor diambil dari counter per
  toko per bulan (jangan dari "angka terbesar yang masih ada", karena itu masalah BL34).
- Poin teknisi: lewat Daftar Jasa (job "Kunjungan on-site"), bukan aturan poin baru.

---

## 2. Fitur unggulan lain yang terlihat

| Fitur mereka | Ringkas | Kita sudah punya? |
|---|---|---|
| **Review Klaim Berulang (AFTEK)** | Invoice pembelian yang muncul di beberapa tiket jadi kandidat review (contoh: satu invoice di 16 tiket), dengan checklist dan status Belum diputuskan / Menunggu konfirmasi / Selesai. Disebut tegas "belum berarti fraud". | Sebagian. AU1 *Tiket Perlu Dicek* menilai tiket per teknisi. Kita belum mengecek **SN atau nota yang sama dipakai klaim berkali-kali**. Layak ditambah. |
| **Riwayat Serial Number (SN 360°)** | Cari atau scan SN/IMEI/invoice, lalu tampil semua servis unit itu beserta garansi aktif/habis. | Belum ada halamannya. SN bisa dicari di daftar tiket, tapi tidak ada tampilan riwayat per unit. Murah dibuat dari data yang ada. Ini juga dasar BL44 (comeback rate). |
| **Scan barcode/QR stiker unit** (tombol di top bar) | Unit diberi stiker, lalu discan untuk membuka tiketnya. | Belum. Berguna di meja toko. |
| **Database Pelanggan 360°** | Daftar 3.185 pelanggan dengan export CSV. | Ada: Data Customer (DC1), dibangun dari tiket. |
| **Log WhatsApp & Email** | Setiap notifikasi otomatis (WA + email) ke customer tercatat dengan status kirim, misalnya email yang gagal ditandai "dead letter". | Belum. Ini yang dimaksud BL43. Mereka sudah mengirim WhatsApp otomatis saat tiket dibuat. |
| **Survei Kepuasan (CSAT)** | Survei chat dan survei servis dikirim dari tiket/visit. Dashboard menampilkan skor 4.6/5 dari 229 ulasan. | Belum. Ini satu-satunya ukuran **kualitas** dari sisi customer. Pelengkap BL44. |
| **SLA per tiket** | Setiap tiket punya batas waktu (H+N), label On Track / Warning / Overdue, filter "Overdue SLA" dan "Tidak update > 3 hari", serta urutan "lama di status". | Sebagian. RMA punya SLA per tahap, toko punya Tindak Lanjut. Tiket servis biasa belum punya label SLA di daftar. |
| **Kelengkapan pengajuan** ("4/6 terpenuhi") | Skor kelengkapan data intake di setiap baris tiket. | Belum. Ide kecil yang membantu admin tahu tiket mana yang perlu dilengkapi. |
| **Alur 8 tahap dengan DP 50%** | Menunggu inspeksi → sparepart → **DP 50%** → dikerjakan → **pelunasan** → siap diambil → closed bill. | Tidak. Kita tidak memodelkan pembayaran (BL32/BL42). Tahap DP/pelunasan relevan kalau kasir masuk ke sistem. |
| **Approval part & stok, PO, gudang, BOM** | Part di tiket butuh approval gudang, ada Purchase Order dan lokasi stok. | Sengaja tidak. Stok dan PO kita ada di Accurate (read-only). |
| **Kanban + auto refresh 30 detik** | Daftar tiket bisa dilihat sebagai tabel atau kanban, dan diperbarui sendiri. | Tidak ada kanban. Auto refresh kita hanya di bel notifikasi. |
| **Halaman publik + Knowledge Base + cek garansi via SN** | Customer bisa mendaftar servis tanpa login, upload foto/video, dan cek garansi dengan SN. | Halaman lacak ada (dengan token). Pendaftaran publik direncanakan lewat e-commerce (BL37). |

---

## 3. Urutan yang saya sarankan

1. **Visit/on-site** sebagai bagian BL37: model, halaman staf, kartu teknisi dengan check-in,
   check-out, dan foto, surat tugas. Biaya lewat Rincian Biaya.
2. **Riwayat per SN**: satu halaman dari data yang sudah ada, tanpa migrasi.
3. **Klaim berulang** (SN atau nota sama, lebih dari N kali): perluasan AU1.
4. **Notifikasi WA otomatis + log kirim** (BL43), lalu **CSAT**.

## 4. Pertanyaan untuk pemilik sebelum Visit dirancang

1. On-site dipakai untuk apa? Klien perusahaan/warnet, rumah customer, atau keduanya?
2. Siapa yang menjadwalkan: koordinator toko, admin, atau teknisi sendiri?
3. Slot jam tetap seperti mereka (4 slot) atau jam bebas?
4. Biaya akomodasi: tarif tetap, per jarak/area, atau gratis di atas nilai tertentu?
5. Wajib check-in/check-out dengan lokasi GPS dan foto, atau cukup foto?
6. Perlu surat tugas resmi bernomor? Kalau ya, siapa penanda tangannya dan bagaimana format
   nomornya?
7. Visit tanpa tiket boleh ada (misalnya survei lokasi/maintenance kontrak), atau setiap visit
   harus menjadi tiket servis?
8. Poin teknisi untuk kunjungan: lewat job Daftar Jasa, dan berapa poinnya?

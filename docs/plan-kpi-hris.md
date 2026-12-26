# Rencana KPI teknisi untuk HRIS

Untuk owner. Ditulis 24 Desember 2026. Langkah B (tautan biaya cek dan jasa rakit) sudah dibuat, belum dirilis. Bagian lain menunggu persetujuan.

HRIS membaca `GET /api/v1/technician-kpi`. Baris "Daily report harian" = poin job ÷ target poin bulanan.

## 1. Sebelum 1 Januari 2027: target dan poin jasa

1. **Poin tiap jasa.** Di produksi (24 Desember) 8 dari 32 jasa aktif masih 0 poin, termasuk Jasa Rakit PC dan beberapa cleaning. Di Desember, 71 dari 235 jasa yang dikerjakan bernilai 0 poin.
2. **Target poin.** Diisi sesudah poin jasa benar, karena angkanya bergantung pada poin itu. Buka Target Teknisi pada bulan **Desember 2026**. Target berlaku mulai bulan yang sedang dibuka, jadi kalau diisi di Januari, Desember tetap kosong.

Poin jasa disimpan di baris tagihan saat baris dibuat. Mengubah poin di Daftar Jasa hanya berlaku untuk baris baru. Baris Desember yang sudah ada perlu diperbarui sekali, dan itu juga mengubah poin tiketnya di leaderboard.

Poin job tidak mencakup klaim garansi dan cleaning tanpa jasa tambahan. Teknisi yang banyak memegang keduanya akan terlihat rendah; pertimbangkan target khusus untuk mereka.

## 2. Jasa "diketik manual"

Teknisi **sudah tidak bisa** mengetik jasa sejak Daftar Jasa dirilis; formulirnya wajib memilih. Baris tanpa tautan yang baru hanya bisa dibuat sistem:

- **Biaya cek Rp 50.000**, otomatis di tiket service. Sistem mencari jasa bernama persis "Diagnosa / Pengecekan". Kalau jasa itu diganti nama atau dinonaktifkan, semua baris berikutnya kehilangan tautan.
- **Jasa dari quotation Rakit PC**, kalau nama dan kodenya tidak cocok dengan Daftar Jasa.

**Terbukti di produksi (24 Desember):** semua baris tanpa tautan, 50 di Desember dan 47 di November, adalah biaya cek otomatis. Jasanya sudah diganti nama menjadi "Pengecekan / Diagnosa" (1 poin). Tidak satu pun diketik teknisi.

### Usulan

| Langkah | Isi | Yang berubah bagi teknisi |
|---|---|---|
| A. Petakan Desember | Baris tanpa tautan dihubungkan ke jasa yang sesuai, sekali jalan, 28–31 Desember | Tidak ada |
| B. Perbaiki sumbernya (sudah dibuat) | Biaya cek dan jasa rakit ditautkan lewat penanda tetap, bukan nama | Tidak ada |
| C. Daftar "Jasa belum terpetakan" | Admin atau Head Teknisi memilih jasanya sekali per nama; berlaku untuk semua baris dengan nama itu | Tidak ada |
| D. Pilihan "Jasa lainnya" | Punya poin kecil dan wajib diberi catatan | Hanya untuk pekerjaan yang tidak ada di daftar |

Saran: A sekarang, C bila baris seperti ini masih muncul. D hanya bila teknisi terbukti memakai jenis biaya "Lainnya" untuk jasa, karena pilihan itu mudah jadi jalan pintas.

Memetakan baris ke jasa berpoin 0 menurunkan `untypedJobs`, tetapi tidak menambah nilai KPI. Karena itu poin jasa (bagian 1) dibereskan lebih dulu.

### Waktu penarikan

`final: true` berarti bulannya sudah lewat, bukan angkanya terkunci. Tagihan tiket Desember masih bisa dilengkapi di Januari. Karena itu HRIS menarik ulang dan mengunci tanggal 5.

## 3a. Bintang 1–5 dari customer

**Alur.** Setelah unit diserahkan, halaman publik tiket menampilkan bintang 1–5 dan komentar opsional. Tautannya dikirim lewat WhatsApp, seperti pesan "siap diambil" sekarang.

**Sumber data.** Tabel baru: tiket, teknisi saat dinilai, bintang, komentar, waktu. Satu tiket satu penilaian. Dihitung di bulan **tiketnya selesai**, bukan bulan penilaian masuk. Dengan begitu `rating.count` ÷ `ticketsFinished` tidak pernah lebih dari 100%. Penilaian yang masuk setelah KPI dikunci tanggal 5 tidak lagi mengubah nilai bulan itu.

**Field baru:** `rating: { count, average }`. `average` bernilai `null` bila belum ada penilaian, bukan 0. Komentar tidak dikirim ke HRIS.

**Batasan**

- Siapa pun yang memegang tautan bisa menilai, termasuk staf. Browser yang sedang login sebagai staf ditolak, tetapi itu tidak menutup semua celah.
- Klaim stok toko tidak punya customer, jadi tidak dinilai.
- Bintang bisa menilai harga atau antrean, bukan teknisinya. Pertanyaannya harus jelas tentang hasil servis.
- Jumlah penilaian kemungkinan sedikit di awal. HRIS perlu batas minimal, misalnya 5 per bulan.
- Pembagi "Penilaian customer" hanya boleh berisi tiket yang bisa dinilai. `quality.ticketsFinished` karena itu tidak memuat klaim stok toko dan tiket tanpa customer.
- Tiket yang selesai di akhir bulan belum tentu sudah diambil, jadi waktu menilainya pendek sebelum dikunci.

## 3b. Kesalahan kerja: tiket gagal dan servis ulang

**Field baru:** `quality: { failedTickets, reworkTickets, ticketsWithSn, ticketsFinished }`. Dua yang terakhir menunjukkan seberapa lengkap datanya.

**Tiket gagal.** Tiket yang dibatalkan atau ditolak tidak selalu salah teknisi; customer juga bisa batal. Perlu pilihan alasan saat membatalkan (customer batal, part tidak ada, tidak bisa diperbaiki, kesalahan pengerjaan, salah input). Hanya "kesalahan pengerjaan" yang dihitung.

**Servis ulang.** Tiket service baru dengan nomor seri sama, masuk paling lama 30 hari setelah tiket pertama selesai. Dihitung untuk teknisi tiket **pertama**, di bulan unit kembali.

**Batasan**

- **Nomor seri belum bisa diandalkan.** Di produksi, hanya 4 dari 121 tiket service Desember punya nomor seri minimal 5 karakter. Di data lama, nomor yang berulang kebanyakan bukan nomor seri: "RAKITAN", "-", "LOQ".
- Karena itu nomor seri harus wajib di tiket service lebih dulu, dengan pilihan "tidak ada / tidak terbaca". Hitungan baru layak dipakai sekitar satu bulan sesudahnya.
- Unit yang kembali bisa punya masalah berbeda. Koordinator menandai "terkait servis sebelumnya" atau tidak; hanya yang ditandai yang dihitung.

## Urutan tahap 3

1. Nomor seri wajib dan pilihan alasan batal, supaya datanya mulai terkumpul.
2. Bintang di halaman publik.
3. Penandaan servis ulang, lalu field baru di API.

Field lama tidak diubah. Response tetap tanpa nama, customer, kode tiket, atau harga per baris. Tahap ini perlu migrasi database, yang dijalankan di VPS sebelum kodenya dirilis.

## Keputusan owner, 24 Desember 2026

1. HRIS menarik pertama kali 1 Januari 2027 (sementara), menarik ulang dan mengunci KPI tanggal 5. Tagihan Desember dilengkapi sebelum tanggal 5.
2. Perbaikan biaya cek dirilis dan baris Desember ditautkan ulang. November tidak diubah.
3. Penilaian customer = `rating.count` ÷ `quality.ticketsFinished`. Kepuasan customer = `rating.average` ÷ 5.
4. Nomor seri wajib di tiket service. Servis ulang dihitung sesudahnya.
5. HRIS belum perlu menyimpan `meta.generatedAt`.
6. Target poin tetap diisi sebelum 1 Januari 2027.

## Keputusan owner, 26 Desember 2026

Dibuat di branch `feat/kpi-jadwal-hris`, belum dirilis.

1. **Cuti dari HRIS mulai KPI Januari 2027**, Februari sebagai cadangan. Setelah token dipasang, jadwal ditarik tiap jam dan bedanya tampil di Pengguna & Akses → Jadwal HRIS. Target baru memakai HRIS setelah Admin memilih bulan mulainya di halaman itu.
2. **Rumus bersama:** cuti, sakit dan izin mengurangi target. Libur mingguan, libur dari HRD dan hari libur nasional tidak. Setengah hari dihitung masuk. Yang masuk atau keluar di tengah bulan mendapat target sesuai porsi hari kalender ia bekerja.
3. **Kuncian:** mulai KPI Januari, angka bulan lalu dikunci di akhir tanggal 4. Koreksi diminta paling lambat pukul 18.00. Kuncian tidak bisa dibuka lagi.
4. **Teknisi** melihat bulan ini dan bulan lalu beserta tiketnya di Angka KPI Saya. Pengingat dikirim tanggal 1 dan 3 pukul 08.00.

HRIS hanya memberi data 31 hari ke belakang. Token harus terpasang sebelum akhir Januari supaya data Januari lengkap.

## Yang masih terbuka

1. Angka target poin: ditunda (owner, 26 Desember 2026), karena penentuan KPI masih bisa berubah. Selama target kosong, HRIS tidak menghitung baris ini 0; atasan yang mengisinya.
2. Poin jasa: usulan 26 Desember dipakai dulu dan berlaku juga untuk baris Desember, keyboard 5 poin. Bila berubah lagi, ubah di Daftar Jasa lalu jalankan ulang `scripts/vps-samakan-poin-desember.sql`, paling lambat sebelum KPI Desember dikunci.
3. Siapa yang menandai servis ulang: Koordinator atau Head Teknisi.

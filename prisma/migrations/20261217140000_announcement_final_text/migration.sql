-- The release note of 2026-12-17, rewritten to the rules as they ended that
-- day: one-item Upgrade from the catalogue with one photo, two or more from
-- the quotation, the Upgrade's assembly fee set by the technician. Text only.
UPDATE `Announcement`
SET `body` = CONCAT_WS('\n',
  'Kamu diminta login ulang karena aplikasi baru diperbarui. Ini yang berubah:',
  '## Tiket Upgrade',
  '- Pilihan perangkat sekarang: Rakitan PC, Laptop, atau Lainnya (ketik sendiri jenisnya, mis. PC AIO). Tidak ada lagi pilihan Office / Gaming.',
  '- Upgrade Rakitan PC 1 barang: cari barangnya di katalog. 2 barang atau lebih: muat quotation e-commerce (kode, link, atau PDF) lalu centang setiap barang yang dibeli di toko. Tiketnya tetap tiket Upgrade.',
  '- Upgrade Rakitan PC tidak mengisi bagian Unitnya dan keluhan customer, cukup catatan bila perlu.',
  '- Jasa Rakit PC di tiket Upgrade masuk otomatis tanpa harga (harga jasa di quotation tidak dipakai). Teknisi wajib mengisi harganya di Rincian Biaya sebelum Start Work. Rakit PC tetap memakai harga jasa dari quotation.',
  '- Upgrade Laptop dan Lainnya tetap seperti sebelumnya.',
  '## Foto Rakit PC & Upgrade Rakitan PC',
  '- Lampiran saat buat tiket: Rakit PC dan Upgrade 2 barang atau lebih minimal 3 foto (rakitan dan setiap komponen yang dibawa). Upgrade 1 barang minimal 1 foto barang upgrade.',
  '- Foto Sebelum Dirakit (First Build): semua komponen disusun sebelum dirakit. Wajib diupload sebelum Start Work.',
  '- Foto Rakitan Selesai: dikirim saat Mark Done, yaitu rakitan yang sudah jadi dengan semua komponen terpasang. Foto ini yang diunduh kasir sebagai foto rakitan jadi.',
  '- Revisi rakitan tetap diupload oleh sales.',
  '## Label foto',
  '- Setiap foto di tiket sekarang punya label: Foto Komponen, Quotation, Sebelum Dirakit, Rakitan Selesai, Serah Terima, dan lainnya.',
  'Pesan ini bisa dibuka lagi dari lonceng notifikasi.'
)
WHERE `id` = 'ann-2026-12-17-foto-rakitan';

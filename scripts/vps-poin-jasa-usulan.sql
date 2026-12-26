-- Poin jasa yang disetujui 26 Desember 2026 (sementara, masih bisa berubah).
-- Hanya mengubah Daftar Jasa; tiket yang sudah tercatat tidak berubah. Untuk
-- Desember, jalankan vps-samakan-poin-desember.sql sesudahnya.
-- Aman dijalankan dua kali, tetapi menimpa poin yang diubah lewat aplikasi.
CREATE TEMPORARY TABLE usulan (nama VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci PRIMARY KEY, poin INT NOT NULL);
INSERT INTO usulan VALUES
  ('Jasa Rakit PC', 5),
  ('Clining repasta pc advance care', 5),
  ('Clining leptop yg kena air + clining repasta', 5),
  ('Clinkng repasta lequit metal', 4),
  ('clining leptop standard care', 2),
  ('clining pc standar care', 2),
  ('Clining only leptop', 2),
  ('Akomondasi jasa onsite', 0),
  ('Pasang Keyboard Laptop', 5),
  ('Jasa pasang keybord leptop', 5);

SELECT u.nama AS jasa, j.points AS poin_lama, u.poin AS poin_baru,
       IF(j.id IS NULL, 'TIDAK DITEMUKAN', IF(j.points = u.poin, 'tetap', 'diubah')) AS hasil
FROM usulan u LEFT JOIN ServiceJob j ON j.name = u.nama ORDER BY u.poin DESC, u.nama;

UPDATE ServiceJob j JOIN usulan u ON u.nama = j.name SET j.points = u.poin, j.updated_at = CURRENT_TIMESTAMP(3) WHERE j.points <> u.poin;

SELECT name AS jasa_aktif_masih_0_poin FROM ServiceJob WHERE is_active = 1 AND points = 0;

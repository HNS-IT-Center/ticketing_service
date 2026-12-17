-- The release note of 2026-12-17 said every Upgrade on a Rakitan PC comes
-- from a quotation. Since the same day only one of two items or more does; a
-- single item is picked from the catalogue. Text only: safe in any order with
-- the code, and harmless to run twice.
UPDATE `Announcement`
SET `body` = REPLACE(
      REPLACE(`body`,
        '- Upgrade Rakitan PC wajib dibuat dari quotation e-commerce (kode, link, atau PDF), sama seperti Rakit PC. Centang setiap barang yang dibawa.',
        '- Upgrade Rakitan PC: 1 barang upgrade cukup dicari di katalog. 2 barang atau lebih wajib dibuat dari quotation e-commerce (kode, link, atau PDF), sama seperti Rakit PC, lalu centang setiap barang yang dibawa. Bagian Unitnya tidak perlu diisi.'),
      '- Lampiran saat buat tiket: minimal 3 foto, yaitu rakitan sesuai quotation (PDF) dan foto setiap komponen yang dibawa.',
      '- Lampiran saat buat tiket: minimal 3 foto, yaitu rakitannya (sesuai quotation bila ada) dan foto setiap komponen atau barang yang dibawa.')
WHERE `id` = 'ann-2026-12-17-foto-rakitan';

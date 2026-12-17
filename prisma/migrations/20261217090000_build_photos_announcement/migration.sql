-- Foto rakitan & tiket Upgrade PC (2026-12-17), plus the release note that
-- announces it. Run on the VPS BEFORE the code reaches `main`.

-- An Upgrade on "Lainnya" keeps the device kind as typed ("PC AIO").
ALTER TABLE `Ticket` ADD COLUMN `device_type_other` VARCHAR(60) NULL;

-- Sessions signed before this moment stop holding (lib/session.ts).
ALTER TABLE `User` ADD COLUMN `sessions_valid_after` DATETIME(3) NULL;

-- A release note in the bell.
ALTER TABLE `Notification` MODIFY `type` ENUM('message', 'status_update', 'assigned', 'completed', 'rma_update', 'needs_assignment', 'schedule', 'announcement') NOT NULL;

-- CreateTable
CREATE TABLE `Announcement` (
    `id` VARCHAR(191) NOT NULL,
    `title` VARCHAR(191) NOT NULL,
    `body` TEXT NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AnnouncementRead` (
    `announcement_id` VARCHAR(191) NOT NULL,
    `user_id` VARCHAR(191) NOT NULL,
    `read_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AnnouncementRead_user_id_idx`(`user_id`),
    PRIMARY KEY (`announcement_id`, `user_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `AnnouncementRead` ADD CONSTRAINT `AnnouncementRead_announcement_id_fkey` FOREIGN KEY (`announcement_id`) REFERENCES `Announcement`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AnnouncementRead` ADD CONSTRAINT `AnnouncementRead_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- ── The release note ────────────────────────────────────────────────────────
INSERT INTO `Announcement` (`id`, `title`, `body`, `created_at`) VALUES (
  'ann-2026-12-17-foto-rakitan',
  'Pembaruan: foto rakitan & tiket Upgrade PC',
  CONCAT_WS('\n',
    'Kamu diminta login ulang karena aplikasi baru diperbarui. Ini yang berubah:',
    '## Tiket Upgrade',
    '- Pilihan perangkat sekarang: Rakitan PC, Laptop, atau Lainnya (ketik sendiri jenisnya, mis. PC AIO). Tidak ada lagi pilihan Office / Gaming.',
    '- Upgrade Rakitan PC wajib dibuat dari quotation e-commerce (kode, link, atau PDF), sama seperti Rakit PC. Centang setiap barang yang dibawa.',
    '- Upgrade Laptop dan Lainnya tetap seperti sebelumnya.',
    '## Foto Rakit PC & Upgrade Rakitan PC',
    '- Lampiran saat buat tiket: minimal 3 foto, yaitu rakitan sesuai quotation (PDF) dan foto setiap komponen yang dibawa.',
    '- Foto Sebelum Dirakit (First Build): semua komponen disusun sebelum dirakit. Wajib diupload sebelum Start Work.',
    '- Foto Rakitan Selesai: dikirim saat Mark Done, yaitu rakitan yang sudah jadi dengan semua komponen terpasang. Foto ini yang diunduh kasir sebagai foto rakitan jadi.',
    '- Revisi rakitan tetap diupload oleh sales.',
    '## Label foto',
    '- Setiap foto di tiket sekarang punya label: Foto Komponen, Quotation, Sebelum Dirakit, Rakitan Selesai, Serah Terima, dan lainnya.',
    'Pesan ini bisa dibuka lagi dari lonceng notifikasi.'
  ),
  NOW(3)
);

-- One bell notification per staff account still in use.
INSERT INTO `Notification` (`id`, `user_id`, `ticket_id`, `type`, `reference_id`, `message`, `is_read`, `created_at`)
SELECT CONCAT('ann-', UUID()), `id`, NULL, 'announcement', 'ann-2026-12-17-foto-rakitan',
       'Pembaruan: foto rakitan & tiket Upgrade PC. Ketuk untuk membaca.', FALSE, NOW(3)
FROM `User`
WHERE `is_active` = TRUE AND `role` NOT IN ('Customer', 'Pending');

-- Everyone signs in again once, and sees the note at the next login.
UPDATE `User` SET `sessions_valid_after` = NOW(3);

-- Two jobs of the Daftar Jasa are put on bills by the app itself: the check fee
-- of a service ticket and the assembly of a PC. They were found by name, so
-- renaming or deactivating one left every later line unlinked — counted as
-- "diketik manual", worth no points. A fixed key finds them instead.
--
-- Run on the VPS BEFORE the code reaches `main`. Safe to run twice.

ALTER TABLE `ServiceJob` ADD COLUMN IF NOT EXISTS `system_key` VARCHAR(191) NULL;
CREATE UNIQUE INDEX IF NOT EXISTS `ServiceJob_system_key_key` ON `ServiceJob`(`system_key`);

-- ── The check fee ───────────────────────────────────────────────────────────
-- By its name; else, when it was renamed, the job its earlier lines link to
-- (a line keeps the name it was given); else the only job that reads like it.
SET @job := (SELECT `id` FROM `ServiceJob` WHERE `system_key` = 'check_fee');
SET @job := COALESCE(@job, (SELECT `id` FROM `ServiceJob` WHERE `name` = 'Diagnosa / Pengecekan'));
SET @job := COALESCE(@job, (
  SELECT `service_job_id` FROM `TicketCharge`
  WHERE `kind` = 'service_fee' AND `description` = 'Diagnosa / Pengecekan' AND `service_job_id` IS NOT NULL
  GROUP BY `service_job_id` ORDER BY COUNT(*) DESC LIMIT 1));
SET @job := COALESCE(@job, (
  SELECT IF(COUNT(*) = 1, MIN(`id`), NULL) FROM `ServiceJob`
  WHERE `name` LIKE '%diagnos%' OR `name` LIKE '%pengecekan%'));
UPDATE `ServiceJob` SET `system_key` = 'check_fee' WHERE `id` = @job AND `system_key` IS NULL;
INSERT INTO `ServiceJob` (`id`, `name`, `points`, `is_active`, `system_key`, `created_at`, `updated_at`)
SELECT UUID(), 'Diagnosa / Pengecekan', 0, true, 'check_fee', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM DUAL WHERE @job IS NULL;

-- ── The PC assembly ─────────────────────────────────────────────────────────
SET @job := (SELECT `id` FROM `ServiceJob` WHERE `system_key` = 'pc_assembly');
SET @job := COALESCE(@job, (SELECT `id` FROM `ServiceJob` WHERE `name` = 'Jasa Rakit PC'));
SET @job := COALESCE(@job, (
  SELECT `service_job_id` FROM `TicketCharge`
  WHERE `kind` = 'service_fee' AND `description` = 'Jasa Rakit PC' AND `service_job_id` IS NOT NULL
  GROUP BY `service_job_id` ORDER BY COUNT(*) DESC LIMIT 1));
SET @job := COALESCE(@job, (
  SELECT IF(COUNT(*) = 1, MIN(`id`), NULL) FROM `ServiceJob` WHERE `accurate_sku` = '101048'));
UPDATE `ServiceJob` SET `system_key` = 'pc_assembly' WHERE `id` = @job AND `system_key` IS NULL;
INSERT INTO `ServiceJob` (`id`, `name`, `default_price`, `points`, `is_active`, `system_key`, `accurate_sku`, `accurate_name`, `created_at`, `updated_at`)
SELECT UUID(), 'Jasa Rakit PC', 150000, 0, true, 'pc_assembly', '101048', 'JASA RAKIT PC', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3)
FROM DUAL WHERE @job IS NULL;

-- ── Catat di riwayat Prisma ─────────────────────────────────────────────────
INSERT INTO `_prisma_migrations` (`id`, `checksum`, `finished_at`, `migration_name`, `started_at`, `applied_steps_count`)
SELECT UUID(), '0e2cc12f22533f0c02bcad4294ed3d70478cde09d80d303b79c4d65277cb0e52', CURRENT_TIMESTAMP(3), '20261224090000_service_job_system_key', CURRENT_TIMESTAMP(3), 1
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `_prisma_migrations` WHERE `migration_name` = '20261224090000_service_job_system_key');

SELECT system_key, name AS jasa, points AS poin, is_active AS aktif FROM ServiceJob WHERE system_key IS NOT NULL;

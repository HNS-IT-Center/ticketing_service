-- Shift hours from HRIS on the stored schedule. Adds four columns; no existing
-- row changes.
--
-- Run on the VPS AFTER vps-20261226150000_kpi_leave_freeze.sql and BEFORE the
-- code reaches `main`. Safe to run twice.

ALTER TABLE `HrisScheduleDay` ADD COLUMN IF NOT EXISTS `shift_name` VARCHAR(100) NULL,
    ADD COLUMN IF NOT EXISTS `shift_start` VARCHAR(5) NULL,
    ADD COLUMN IF NOT EXISTS `shift_end` VARCHAR(5) NULL,
    ADD COLUMN IF NOT EXISTS `half_day` BOOLEAN NOT NULL DEFAULT false;

INSERT INTO `_prisma_migrations` (`id`, `checksum`, `finished_at`, `migration_name`, `started_at`, `applied_steps_count`)
SELECT UUID(), 'f83391d76df72dce702838a10e1c477a76f7382911fb61ba3971b6f8b1f42129', CURRENT_TIMESTAMP(3), '20261227090000_hris_shift_hours', CURRENT_TIMESTAMP(3), 1
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `_prisma_migrations` WHERE `migration_name` = '20261227090000_hris_shift_hours');

SELECT COUNT(*) AS kolom_siap FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'HrisScheduleDay' AND column_name IN ('shift_name', 'shift_start', 'shift_end', 'half_day');

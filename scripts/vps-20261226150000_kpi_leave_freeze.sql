-- KPI for HRIS: a stored copy of the HRIS schedule, the month lock, once-only
-- jobs, and the bell's kpi_check type. Adds only; no existing row changes.
--
-- Run on the VPS BEFORE the code reaches `main`. Safe to run twice.

-- AlterTable
ALTER TABLE `Notification` MODIFY `type` ENUM('message', 'status_update', 'assigned', 'completed', 'rma_update', 'needs_assignment', 'schedule', 'announcement', 'kpi_check') NOT NULL;

-- CreateTable
CREATE TABLE IF NOT EXISTS `HrisScheduleDay` (
    `technician_id` VARCHAR(191) NOT NULL,
    `date` DATE NOT NULL,
    `kind` VARCHAR(16) NOT NULL,

    PRIMARY KEY (`technician_id`, `date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `HrisScheduleSync` (
    `id` VARCHAR(16) NOT NULL,
    `last_attempt_at` DATETIME(3) NULL,
    `last_success_at` DATETIME(3) NULL,
    `last_error` TEXT NULL,
    `use_from_month` VARCHAR(7) NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `KpiMonthFreeze` (
    `month` VARCHAR(7) NOT NULL,
    `frozen_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `data` JSON NOT NULL,

    PRIMARY KEY (`month`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE IF NOT EXISTS `JobRun` (
    `key` VARCHAR(100) NOT NULL,
    `ran_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `HrisScheduleDay` ADD CONSTRAINT `HrisScheduleDay_technician_id_fkey` FOREIGN KEY IF NOT EXISTS (`technician_id`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


INSERT INTO `_prisma_migrations` (`id`, `checksum`, `finished_at`, `migration_name`, `started_at`, `applied_steps_count`)
SELECT UUID(), 'b84d49a2ee2a1a86df40247e1157a69783c5b1085fabd208b2eb5ee24658093d', CURRENT_TIMESTAMP(3), '20261226150000_kpi_leave_freeze', CURRENT_TIMESTAMP(3), 1
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `_prisma_migrations` WHERE `migration_name` = '20261226150000_kpi_leave_freeze');

SELECT COUNT(*) AS tabel_siap FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN ('HrisScheduleDay', 'HrisScheduleSync', 'KpiMonthFreeze', 'JobRun');

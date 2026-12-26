-- KPI for HRIS (owner, 2026-12-26): a stored copy of the HRIS schedule, the
-- month lock, once-only jobs, and the bell's kpi_check type. Adds only.
-- AlterTable
ALTER TABLE `Notification` MODIFY `type` ENUM('message', 'status_update', 'assigned', 'completed', 'rma_update', 'needs_assignment', 'schedule', 'announcement', 'kpi_check') NOT NULL;

-- CreateTable
CREATE TABLE `HrisScheduleDay` (
    `technician_id` VARCHAR(191) NOT NULL,
    `date` DATE NOT NULL,
    `kind` VARCHAR(16) NOT NULL,

    PRIMARY KEY (`technician_id`, `date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `HrisScheduleSync` (
    `id` VARCHAR(16) NOT NULL,
    `last_attempt_at` DATETIME(3) NULL,
    `last_success_at` DATETIME(3) NULL,
    `last_error` TEXT NULL,
    `use_from_month` VARCHAR(7) NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `KpiMonthFreeze` (
    `month` VARCHAR(7) NOT NULL,
    `frozen_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `data` JSON NOT NULL,

    PRIMARY KEY (`month`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `JobRun` (
    `key` VARCHAR(100) NOT NULL,
    `ran_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `HrisScheduleDay` ADD CONSTRAINT `HrisScheduleDay_technician_id_fkey` FOREIGN KEY (`technician_id`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


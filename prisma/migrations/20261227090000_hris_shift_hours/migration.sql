-- Shift hours from HRIS (owner, 2026-12-27), for the schedule pages. Adds only.
-- AlterTable
ALTER TABLE `HrisScheduleDay` ADD COLUMN `shift_name` VARCHAR(100) NULL,
    ADD COLUMN `shift_start` VARCHAR(5) NULL,
    ADD COLUMN `shift_end` VARCHAR(5) NULL,
    ADD COLUMN `half_day` BOOLEAN NOT NULL DEFAULT false;

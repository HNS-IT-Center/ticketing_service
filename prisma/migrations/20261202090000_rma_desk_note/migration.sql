-- AlterTable
ALTER TABLE `RmaCase` ADD COLUMN `desk_note` TEXT NULL,
    ADD COLUMN `desk_note_at` DATETIME(3) NULL,
    ADD COLUMN `desk_note_by_name` VARCHAR(191) NULL;

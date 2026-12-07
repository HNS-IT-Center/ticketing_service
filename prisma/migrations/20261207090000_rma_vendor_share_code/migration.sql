-- AlterTable
ALTER TABLE `RmaCase` ADD COLUMN `vendor_share_code` VARCHAR(191) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `RmaCase_vendor_share_code_key` ON `RmaCase`(`vendor_share_code`);

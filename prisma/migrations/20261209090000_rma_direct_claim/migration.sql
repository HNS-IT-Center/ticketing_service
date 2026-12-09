-- AlterTable
ALTER TABLE `RmaCase` ADD COLUMN `direct_entry` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `legacy_claim_code` VARCHAR(191) NULL;

-- CreateIndex
CREATE INDEX `RmaCase_legacy_claim_code_idx` ON `RmaCase`(`legacy_claim_code`);

-- "Gudang Klaim": where a claim opened directly by the RMA desk sits when the
-- store it came from is not known (owner, 2026-12-09). Inactive, so it is not
-- offered at intake and not counted as a shop in the business dashboard; its
-- code gives readable ticket and RMA codes (GKL-000001, RMA-GKL-2606-0001).
INSERT INTO `StoreLocation` (`id`, `name`, `code`, `address`, `is_active`, `created_at`, `updated_at`)
SELECT 'store_gudang_klaim', 'Gudang Klaim', 'GKL', NULL, false, NOW(3), NOW(3) FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `StoreLocation` WHERE `code` = 'GKL' OR `name` = 'Gudang Klaim');

-- The new page and the back-dating permission, for the roles that run the
-- desk. Back-dating is meant for the migration week; the Owner unticks it in
-- Role & Izin afterwards.
INSERT IGNORE INTO `AccessRoleGrant` (`role_id`, `capability`)
SELECT `id`, 'page_rma_direct_claim' FROM `AccessRole` WHERE `id` IN ('role_admin', 'role_rma');
INSERT IGNORE INTO `AccessRoleGrant` (`role_id`, `capability`)
SELECT `id`, 'rma_backdate' FROM `AccessRole` WHERE `id` IN ('role_admin', 'role_rma');

-- CreateTable
CREATE TABLE `ApiClient` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `token_hash` VARCHAR(64) NOT NULL,
    `token_prefix` VARCHAR(16) NOT NULL,
    `scopes` JSON NOT NULL,
    `created_by_id` VARCHAR(191) NULL,
    `created_by_name` TEXT NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `rotated_at` DATETIME(3) NULL,
    `revoked_at` DATETIME(3) NULL,
    `last_used_at` DATETIME(3) NULL,

    UNIQUE INDEX `ApiClient_name_key`(`name`),
    UNIQUE INDEX `ApiClient_token_hash_key`(`token_hash`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;


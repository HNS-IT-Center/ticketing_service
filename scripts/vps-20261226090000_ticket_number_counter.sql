-- The last ticket number each store has given out in a year. From 1 January
-- 2027 a ticket code reads NGH-01-150127-0012, and the last part comes from here.
--
-- Run on the VPS BEFORE the code reaches `main`. Safe to run twice.

CREATE TABLE IF NOT EXISTS `TicketNumberCounter` (
    `store_code` VARCHAR(191) NOT NULL,
    `year` INTEGER NOT NULL,
    `last_number` INTEGER NOT NULL,

    PRIMARY KEY (`store_code`, `year`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `_prisma_migrations` (`id`, `checksum`, `finished_at`, `migration_name`, `started_at`, `applied_steps_count`)
SELECT UUID(), 'd3271ecd3f861805d21c3e881a05a62c76f21e5f5e7b05dbc55031443b6e0061', CURRENT_TIMESTAMP(3), '20261226090000_ticket_number_counter', CURRENT_TIMESTAMP(3), 1
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `_prisma_migrations` WHERE `migration_name` = '20261226090000_ticket_number_counter');

SELECT COUNT(*) AS tabel_siap FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'TicketNumberCounter';

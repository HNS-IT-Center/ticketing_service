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

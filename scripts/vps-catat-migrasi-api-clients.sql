-- Records the one migration production has but never wrote down, and lists any
-- other that is not recorded. Run on the VPS BEFORE the "pembaruan database belum
-- terpasang" warning (lib/migrations.ts) reaches `main`, or administrators would
-- see a warning about a table that is there and working. Safe to run twice.
--
-- Nothing but `_prisma_migrations` is written, and only when `ApiClient` exists.

INSERT INTO `_prisma_migrations` (`id`, `checksum`, `finished_at`, `migration_name`, `started_at`, `applied_steps_count`)
SELECT UUID(), '77fa6070c5ad92f1990d44591eef8301b7f68ffb37bd8e2785528b530844fcc6', CURRENT_TIMESTAMP(3), '20261214090000_api_clients', CURRENT_TIMESTAMP(3), 1
FROM DUAL
WHERE EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'ApiClient')
  AND NOT EXISTS (SELECT 1 FROM `_prisma_migrations` WHERE `migration_name` = '20261214090000_api_clients');

-- Must read 0 before the push. Any name listed under it needs looking at:
-- is its table or column really there, and only the record missing?
SELECT COUNT(*) AS belum_tercatat FROM (
  SELECT '00000000000000_baseline' AS nama
  UNION ALL SELECT '20261002000100_drop_usertitle_emoji_default'
  UNION ALL SELECT '20261003044818_add_deleted_ticket_log'
  UNION ALL SELECT '20261005034809_add_ticket_replaced_part'
  UNION ALL SELECT '20261005035624_add_replaced_part_photos'
  UNION ALL SELECT '20261008061124_warranty_intake_ownership'
  UNION ALL SELECT '20261016032623_rma_free_text_columns'
  UNION ALL SELECT '20261019020000_sso_client'
  UNION ALL SELECT '20261019060000_replaced_part_catalog'
  UNION ALL SELECT '20261019080000_attachment_kind'
  UNION ALL SELECT '20261019100000_access_rules_vendors'
  UNION ALL SELECT '20261019120000_ticket_charges'
  UNION ALL SELECT '20261019140000_vendor_roles_and_claims'
  UNION ALL SELECT '20261020020000_ticket_catalog_unit'
  UNION ALL SELECT '20261020040000_service_jobs'
  UNION ALL SELECT '20261020060000_technician_targets'
  UNION ALL SELECT '20261020080000_service_job_accurate_item'
  UNION ALL SELECT '20261026090000_catalog_pc_build_upgrade_items'
  UNION ALL SELECT '20261027020000_vendor_location'
  UNION ALL SELECT '20261103080000_ticket_public_short_code'
  UNION ALL SELECT '20261104060000_activity_log'
  UNION ALL SELECT '20261104090000_ticket_device_brand'
  UNION ALL SELECT '20261105090000_pc_build_quotation'
  UNION ALL SELECT '20261109090000_store_supervisor_role'
  UNION ALL SELECT '20261109090100_store_supervisor_assignment'
  UNION ALL SELECT '20261110090000_stock_admin_role'
  UNION ALL SELECT '20261110100000_finance_role'
  UNION ALL SELECT '20261113090000_ticket_points_excluded'
  UNION ALL SELECT '20261116090000_pc_build_quote_api'
  UNION ALL SELECT '20261118090000_owner_role'
  UNION ALL SELECT '20261119090000_access_roles'
  UNION ALL SELECT '20261119120000_day_off_rules'
  UNION ALL SELECT '20261202090000_rma_desk_note'
  UNION ALL SELECT '20261207090000_rma_vendor_share_code'
  UNION ALL SELECT '20261209090000_rma_direct_claim'
  UNION ALL SELECT '20261214090000_api_clients'
  UNION ALL SELECT '20261217090000_build_photos_announcement'
  UNION ALL SELECT '20261217120000_announcement_upgrade_rule'
  UNION ALL SELECT '20261217140000_announcement_final_text'
  UNION ALL SELECT '20261224090000_service_job_system_key'
  UNION ALL SELECT '20261226090000_ticket_number_counter'
  UNION ALL SELECT '20261226150000_kpi_leave_freeze'
  UNION ALL SELECT '20261227090000_hris_shift_hours'
) perlu
WHERE NOT EXISTS (
  SELECT 1 FROM `_prisma_migrations` m
  WHERE m.`migration_name` = perlu.nama COLLATE utf8mb4_unicode_ci AND m.`finished_at` IS NOT NULL AND m.`rolled_back_at` IS NULL
);
SELECT perlu.nama AS nama_belum_tercatat FROM (
  SELECT '00000000000000_baseline' AS nama
  UNION ALL SELECT '20261002000100_drop_usertitle_emoji_default'
  UNION ALL SELECT '20261003044818_add_deleted_ticket_log'
  UNION ALL SELECT '20261005034809_add_ticket_replaced_part'
  UNION ALL SELECT '20261005035624_add_replaced_part_photos'
  UNION ALL SELECT '20261008061124_warranty_intake_ownership'
  UNION ALL SELECT '20261016032623_rma_free_text_columns'
  UNION ALL SELECT '20261019020000_sso_client'
  UNION ALL SELECT '20261019060000_replaced_part_catalog'
  UNION ALL SELECT '20261019080000_attachment_kind'
  UNION ALL SELECT '20261019100000_access_rules_vendors'
  UNION ALL SELECT '20261019120000_ticket_charges'
  UNION ALL SELECT '20261019140000_vendor_roles_and_claims'
  UNION ALL SELECT '20261020020000_ticket_catalog_unit'
  UNION ALL SELECT '20261020040000_service_jobs'
  UNION ALL SELECT '20261020060000_technician_targets'
  UNION ALL SELECT '20261020080000_service_job_accurate_item'
  UNION ALL SELECT '20261026090000_catalog_pc_build_upgrade_items'
  UNION ALL SELECT '20261027020000_vendor_location'
  UNION ALL SELECT '20261103080000_ticket_public_short_code'
  UNION ALL SELECT '20261104060000_activity_log'
  UNION ALL SELECT '20261104090000_ticket_device_brand'
  UNION ALL SELECT '20261105090000_pc_build_quotation'
  UNION ALL SELECT '20261109090000_store_supervisor_role'
  UNION ALL SELECT '20261109090100_store_supervisor_assignment'
  UNION ALL SELECT '20261110090000_stock_admin_role'
  UNION ALL SELECT '20261110100000_finance_role'
  UNION ALL SELECT '20261113090000_ticket_points_excluded'
  UNION ALL SELECT '20261116090000_pc_build_quote_api'
  UNION ALL SELECT '20261118090000_owner_role'
  UNION ALL SELECT '20261119090000_access_roles'
  UNION ALL SELECT '20261119120000_day_off_rules'
  UNION ALL SELECT '20261202090000_rma_desk_note'
  UNION ALL SELECT '20261207090000_rma_vendor_share_code'
  UNION ALL SELECT '20261209090000_rma_direct_claim'
  UNION ALL SELECT '20261214090000_api_clients'
  UNION ALL SELECT '20261217090000_build_photos_announcement'
  UNION ALL SELECT '20261217120000_announcement_upgrade_rule'
  UNION ALL SELECT '20261217140000_announcement_final_text'
  UNION ALL SELECT '20261224090000_service_job_system_key'
  UNION ALL SELECT '20261226090000_ticket_number_counter'
  UNION ALL SELECT '20261226150000_kpi_leave_freeze'
  UNION ALL SELECT '20261227090000_hris_shift_hours'
) perlu
WHERE NOT EXISTS (
  SELECT 1 FROM `_prisma_migrations` m
  WHERE m.`migration_name` = perlu.nama COLLATE utf8mb4_unicode_ci AND m.`finished_at` IS NOT NULL AND m.`rolled_back_at` IS NULL
);

-- BACA SAJA. Pengecekan awal Januari 2027: kode tiket baru, jadwal HRIS,
-- pengingat KPI, client API, dan tiket Desember yang jasanya belum lengkap.
-- Tanpa nama customer, tanpa token, tanpa harga. Waktu ditampilkan WIB.
SET SESSION TRANSACTION READ ONLY;

SELECT '1. Kode tiket sejak 1 Januari' AS bagian;
SELECT ticket_code, ticket_type, DATE_FORMAT(created_at + INTERVAL 7 HOUR, '%d/%m %H:%i') AS dibuat,
       IF(ticket_code REGEXP '^.+-0[1-5]-[0-9]{6}-[0-9]{4,}$', 'baru', 'FORMAT LAMA') AS format
FROM Ticket WHERE created_at >= '2026-12-31 17:00:00' ORDER BY created_at LIMIT 60;
SELECT store_code, year, last_number FROM TicketNumberCounter ORDER BY store_code, year;

SELECT '2. Jadwal HRIS' AS bagian;
SELECT DATE_FORMAT(last_attempt_at + INTERVAL 7 HOUR, '%d/%m %H:%i') AS dicoba,
       DATE_FORMAT(last_success_at + INTERVAL 7 HOUR, '%d/%m %H:%i') AS berhasil,
       IF(last_error IS NULL, '-', 'ADA ERROR') AS error, use_from_month AS sumber_cuti_mulai
FROM HrisScheduleSync;
SELECT MIN(date) AS dari, MAX(date) AS sampai, COUNT(DISTINCT technician_id) AS teknisi,
       SUM(kind = 'absent' AND date BETWEEN '2027-01-01' AND '2027-01-31') AS hari_cuti_januari
FROM HrisScheduleDay;
SELECT u.name AS libur_5_januari FROM HrisScheduleDay d JOIN User u ON u.id = d.technician_id
WHERE d.date = '2027-01-05' AND d.kind = 'off' AND u.is_active = 1 ORDER BY u.name;

SELECT '3. Pengingat cek KPI' AS bagian;
SELECT `key`, DATE_FORMAT(ran_at + INTERVAL 7 HOUR, '%d/%m %H:%i') AS dijalankan FROM JobRun ORDER BY ran_at;
SELECT reference_id AS bulan, COUNT(*) AS terkirim, SUM(is_read = 1) AS dibaca
FROM Notification WHERE type = 'kpi_check' GROUP BY reference_id;

SELECT '4. Client API' AS bagian;
SELECT name, CAST(scopes AS CHAR) AS izin, IF(revoked_at IS NULL, 'aktif', 'dicabut') AS status,
       DATE_FORMAT(last_used_at + INTERVAL 7 HOUR, '%d/%m %H:%i') AS terakhir_dipakai
FROM ApiClient ORDER BY name;

SELECT '5. Tiket Desember yang jasanya belum lengkap' AS bagian;
WITH selesai AS (SELECT ticket_id, MIN(created_at) AS at FROM TicketStatusLog WHERE new_status = 'done' GROUP BY ticket_id),
jasa AS (
  SELECT ticket_id, COUNT(*) AS baris, SUM(service_job_id IS NULL) AS belum_terhubung,
         SUM(service_job_id IS NOT NULL AND unit_price IS NULL) AS tanpa_harga
  FROM TicketCharge WHERE kind = 'service_fee' GROUP BY ticket_id)
SELECT t.ticket_code, u.name AS teknisi, t.ticket_type AS jenis, t.status,
       DATE_FORMAT(s.at + INTERVAL 7 HOUR, '%d/%m') AS selesai,
       CONCAT_WS(', ', IF(COALESCE(j.baris, 0) = 0, 'belum ada jasa', NULL),
         IF(j.belum_terhubung > 0, 'jasa belum terhubung', NULL), IF(j.tanpa_harga > 0, 'jasa tanpa harga', NULL)) AS masalah
FROM Ticket t JOIN selesai s ON s.ticket_id = t.id JOIN User u ON u.id = t.technician_id LEFT JOIN jasa j ON j.ticket_id = t.id
WHERE s.at >= '2026-11-30 17:00:00' AND s.at < '2026-12-31 17:00:00'
  AND (t.ticket_type IN ('service', 'pc_build') OR (t.ticket_type IN ('cleaning', 'upgrade') AND j.baris > 0))
  AND (COALESCE(j.baris, 0) = 0 OR j.belum_terhubung > 0 OR j.tanpa_harga > 0)
ORDER BY u.name, s.at;

SELECT '6. NGH-000410' AS bagian;
SELECT t.ticket_code, t.status, u.name AS teknisi, IF(t.points_excluded_at IS NULL, 'dihitung', 'poin dihapus') AS poin,
       COUNT(c.id) AS baris_jasa, SUM(c.id IS NOT NULL AND c.unit_price IS NULL) AS tanpa_harga
FROM Ticket t LEFT JOIN User u ON u.id = t.technician_id LEFT JOIN TicketCharge c ON c.ticket_id = t.id AND c.kind = 'service_fee'
WHERE t.ticket_code = 'NGH-000410' GROUP BY t.id, t.ticket_code, t.status, u.name, t.points_excluded_at;

SELECT '7. Migrasi yang tercatat' AS bagian;
SELECT migration_name, DATE_FORMAT(finished_at + INTERVAL 7 HOUR, '%d/%m/%Y %H:%i') AS selesai
FROM _prisma_migrations WHERE migration_name >= '202612' ORDER BY migration_name;

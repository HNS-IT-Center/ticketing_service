-- Cek KPI teknisi, BACA SAJA (hanya SELECT). Aturannya sama dengan laporan
-- Target Teknisi (lib/reports/technicians-data.ts): tiket dihitung di bulan
-- WIB saat PERTAMA kali "done", milik teknisi yang memegangnya.
-- Tidak menampilkan customer atau kode tiket.
SET SESSION TRANSACTION READ ONLY;

SELECT '1. DAFTAR JASA' AS bagian;
SELECT name AS jasa, points AS poin, is_active AS aktif, accurate_sku AS kode, updated_at AS diubah
FROM ServiceJob ORDER BY is_active DESC, name;

SELECT '2. PERUBAHAN DAFTAR JASA' AS bagian;
SELECT created_at, summary FROM ActivityLog
WHERE action IN ('service_job.create', 'service_job.update', 'service_job.delete')
ORDER BY created_at DESC LIMIT 60;

SELECT '3. TARGET TERSIMPAN' AS bagian;
SELECT IF(t.scope = 'default', 'bawaan', COALESCE(u.name, t.scope)) AS untuk, t.effective_month AS mulai,
       t.jobs AS jasa, t.revenue AS omzet, t.points AS poin, t.use_default AS pakai_bawaan
FROM TechnicianTarget t LEFT JOIN User u ON u.id = t.scope ORDER BY t.effective_month, untuk;

SELECT '4. HASIL PER TEKNISI PER BULAN' AS bagian;
WITH selesai AS (
  SELECT ticket_id, DATE_FORMAT(MIN(created_at) + INTERVAL 7 HOUR, '%Y-%m') AS bulan
  FROM TicketStatusLog WHERE new_status = 'done' GROUP BY ticket_id
)
SELECT s.bulan, u.name AS teknisi, COUNT(DISTINCT t.id) AS tiket,
       COALESCE(SUM(IF(c.service_job_id IS NOT NULL, c.quantity, 0)), 0) AS jasa,
       COALESCE(SUM(IF(c.service_job_id IS NOT NULL AND t.points_excluded_at IS NULL, COALESCE(c.job_points, 0) * c.quantity, 0)), 0) AS poin,
       COALESCE(SUM(IF(c.service_job_id IS NOT NULL AND COALESCE(c.job_points, 0) = 0, c.quantity, 0)), 0) AS jasa_0_poin,
       COALESCE(SUM(IF(c.id IS NOT NULL AND c.service_job_id IS NULL, c.quantity, 0)), 0) AS tanpa_tautan
FROM selesai s
JOIN Ticket t ON t.id = s.ticket_id
JOIN User u ON u.id = t.technician_id
LEFT JOIN TicketCharge c ON c.ticket_id = t.id AND c.kind = 'service_fee'
WHERE s.bulan >= '2026-10'
  AND (t.ticket_type IN ('service', 'pc_build') OR (t.ticket_type IN ('cleaning', 'upgrade') AND c.id IS NOT NULL))
GROUP BY s.bulan, u.id, u.name ORDER BY s.bulan, poin DESC;

SELECT '5. ISI BARIS TANPA TAUTAN (selesai sejak November)' AS bagian;
WITH selesai AS (
  SELECT ticket_id, DATE_FORMAT(MIN(created_at) + INTERVAL 7 HOUR, '%Y-%m') AS bulan
  FROM TicketStatusLog WHERE new_status = 'done' GROUP BY ticket_id
)
SELECT s.bulan, t.ticket_type AS jenis, c.description AS tertulis, SUM(c.quantity) AS jumlah,
       COUNT(DISTINCT t.technician_id) AS teknisi,
       SUM(ABS(TIMESTAMPDIFF(SECOND, t.created_at, c.created_at)) <= 60) AS dibuat_bersama_tiket,
       MIN(c.created_at) AS pertama, MAX(c.created_at) AS terakhir
FROM TicketCharge c JOIN Ticket t ON t.id = c.ticket_id JOIN selesai s ON s.ticket_id = t.id
WHERE c.kind = 'service_fee' AND c.service_job_id IS NULL AND s.bulan >= '2026-11'
GROUP BY s.bulan, t.ticket_type, c.description ORDER BY s.bulan DESC, jumlah DESC LIMIT 100;

SELECT '6. BIAYA JENIS LAINNYA (mungkin jasa yang salah tempat)' AS bagian;
SELECT description AS tertulis, COUNT(*) AS jumlah FROM TicketCharge
WHERE kind = 'other' AND created_at >= '2026-11-30 17:00:00'
GROUP BY description ORDER BY jumlah DESC LIMIT 60;

SELECT '7. KELENGKAPAN NOMOR SERI TIKET SERVICE' AS bagian;
SELECT DATE_FORMAT(created_at + INTERVAL 7 HOUR, '%Y-%m') AS bulan, COUNT(*) AS tiket,
       SUM(CHAR_LENGTH(TRIM(COALESCE(device_sn, ''))) >= 5) AS sn_terisi
FROM Ticket WHERE ticket_type = 'service' GROUP BY bulan ORDER BY bulan;

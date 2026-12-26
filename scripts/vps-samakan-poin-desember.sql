-- Menyamakan poin di baris jasa Desember 2026 dengan poin di Daftar Jasa
-- sekarang. Dijalankan ulang setiap kali poin jasa berubah, SAMPAI KPI
-- Desember dikunci (5 Januari 2027). Sesudah itu jangan dijalankan lagi.
-- Hanya tiket yang pertama kali selesai di Desember WIB atau belum selesai;
-- November dan Januari tidak disentuh. Harga dan nama baris tidak berubah.
CREATE TEMPORARY TABLE baris AS
SELECT c.id, t.technician_id, c.quantity, c.job_points AS lama, j.points AS baru, s.at IS NOT NULL AS selesai
FROM TicketCharge c
JOIN ServiceJob j ON j.id = c.service_job_id
JOIN Ticket t ON t.id = c.ticket_id
LEFT JOIN (SELECT ticket_id, MIN(created_at) AS at FROM TicketStatusLog WHERE new_status = 'done' GROUP BY ticket_id) s ON s.ticket_id = c.ticket_id
WHERE c.kind = 'service_fee' AND NOT (c.job_points <=> j.points)
  AND (s.at IS NULL OR (s.at >= '2026-11-30 17:00:00' AND s.at < '2026-12-31 17:00:00'));

SELECT COALESCE(u.name, '(tanpa teknisi)') AS teknisi, COUNT(*) AS baris_berubah,
       SUM(IF(b.selesai, (b.baru - COALESCE(b.lama, 0)) * b.quantity, 0)) AS selisih_poin_desember
FROM baris b LEFT JOIN User u ON u.id = b.technician_id GROUP BY u.id, u.name ORDER BY 3 DESC;

START TRANSACTION;
UPDATE TicketCharge c JOIN baris b ON b.id = c.id SET c.job_points = b.baru;
SELECT ROW_COUNT() AS baris_disamakan;
COMMIT;

-- Hanya membaca. Baris jasa Desember 2026 dengan jumlah lebih dari 1 (poinnya
-- dikali jumlah), dan total poin tiap teknisi seperti di Target Teknisi.
CREATE TEMPORARY TABLE des AS
SELECT t.id, t.ticket_code, t.technician_id, t.points_excluded_at
FROM Ticket t JOIN (SELECT ticket_id, MIN(created_at) AS at FROM TicketStatusLog WHERE new_status = 'done' GROUP BY ticket_id) s ON s.ticket_id = t.id
WHERE s.at >= '2026-11-30 17:00:00' AND s.at < '2026-12-31 17:00:00' AND t.technician_id IS NOT NULL;

SELECT u.name AS teknisi, d.ticket_code AS tiket, j.name AS jasa, c.quantity AS jumlah, c.job_points AS poin, c.quantity * c.job_points AS total_poin
FROM des d JOIN TicketCharge c ON c.ticket_id = d.id AND c.kind = 'service_fee' JOIN User u ON u.id = d.technician_id
LEFT JOIN ServiceJob j ON j.id = c.service_job_id
WHERE c.quantity > 1 ORDER BY 6 DESC;

SELECT u.name AS teknisi, COUNT(DISTINCT d.id) AS tiket,
       SUM(IF(c.service_job_id IS NULL, 0, c.quantity)) AS jasa,
       SUM(IF(d.points_excluded_at IS NULL, COALESCE(c.job_points, 0) * c.quantity, 0)) AS poin,
       SUM(IF(d.points_excluded_at IS NULL, COALESCE(c.job_points, 0), 0)) AS poin_jika_jumlah_1,
       SUM(c.service_job_id IS NULL) AS belum_tertaut
FROM des d JOIN TicketCharge c ON c.ticket_id = d.id AND c.kind = 'service_fee' JOIN User u ON u.id = d.technician_id
GROUP BY u.id, u.name ORDER BY poin DESC;

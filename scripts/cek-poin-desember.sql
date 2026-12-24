-- BACA SAJA. Jasa 0 poin yang dikerjakan di Desember, dan tiket yang biaya
-- ceknya tercatat dua kali (baris otomatis + dipilih sendiri).
SET SESSION TRANSACTION READ ONLY;
WITH selesai AS (SELECT ticket_id, MIN(created_at) AS at FROM TicketStatusLog WHERE new_status = 'done' GROUP BY ticket_id)
SELECT u.name AS teknisi, c.description AS jasa_0_poin, SUM(c.quantity) AS jumlah
FROM TicketCharge c JOIN Ticket t ON t.id = c.ticket_id JOIN selesai s ON s.ticket_id = t.id JOIN User u ON u.id = t.technician_id
WHERE c.kind = 'service_fee' AND c.service_job_id IS NOT NULL AND COALESCE(c.job_points, 0) = 0
  AND s.at >= '2026-11-30 17:00:00' AND t.points_excluded_at IS NULL
GROUP BY u.id, u.name, c.description ORDER BY teknisi, jumlah DESC;
SELECT COUNT(DISTINCT a.ticket_id) AS tiket_biaya_cek_dobel
FROM TicketCharge a JOIN TicketCharge b ON b.ticket_id = a.ticket_id AND b.id <> a.id
JOIN ServiceJob j ON j.id = b.service_job_id AND j.system_key = 'check_fee'
WHERE a.kind = 'service_fee' AND a.service_job_id IS NULL AND a.description = 'Diagnosa / Pengecekan';

-- Menautkan baris biaya cek otomatis ke jasanya di Daftar Jasa, dengan poin
-- jasa itu sekarang. Hanya tiket yang pertama kali selesai sejak 1 Desember
-- 2026 WIB atau belum selesai; November tidak disentuh. Tiket yang sudah punya
-- baris cek pilihan sendiri dilewati supaya tidak dihitung dua kali.
-- Harga dan nama baris tidak berubah. Aman dijalankan dua kali.
START TRANSACTION;
UPDATE TicketCharge c
JOIN ServiceJob j ON j.system_key = 'check_fee'
LEFT JOIN (SELECT ticket_id, MIN(created_at) AS at FROM TicketStatusLog WHERE new_status = 'done' GROUP BY ticket_id) s ON s.ticket_id = c.ticket_id
LEFT JOIN (SELECT DISTINCT x.ticket_id FROM TicketCharge x JOIN ServiceJob k ON k.id = x.service_job_id AND k.system_key = 'check_fee') d ON d.ticket_id = c.ticket_id
SET c.service_job_id = j.id, c.job_points = j.points
WHERE c.kind = 'service_fee' AND c.service_job_id IS NULL AND c.description = 'Diagnosa / Pengecekan'
  AND (s.at IS NULL OR s.at >= '2026-11-30 17:00:00') AND d.ticket_id IS NULL;
SELECT ROW_COUNT() AS baris_ditautkan;
COMMIT;

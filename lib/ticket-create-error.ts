/**
 * What the create-ticket form says when the server fails.
 *
 * The action used to answer with `err.message`, so on 2027-01-02 a technician
 * read "Raw query failed. Code: 1146. Table 'ticketing.TicketNumberCounter'
 * doesn't exist". The detail belongs in the server log; the screen says what
 * happened to the ticket and what to do next.
 */

/** It failed before the ticket existed: sending the form again is safe. */
export const TICKET_NOT_CREATED =
  "Tiket belum dibuat karena ada gangguan di server. Isian Anda tidak hilang — coba lagi sebentar lagi. Bila tetap gagal, hubungi admin.";

/**
 * It failed after the ticket was saved, while its details (status history,
 * photos, bill lines) were being written. Saying "try again" here would leave
 * the same unit with two tickets.
 */
export function ticketPartlySavedMessage(ticketCode: string): string {
  return `Tiket ${ticketCode} sudah dibuat, tetapi sebagian datanya gagal disimpan. Jangan buat tiket baru — buka ${ticketCode} di daftar tiket, cek isinya, dan kabari admin.`;
}

/**
 * The browser never got an answer, usually because the signal dropped. The
 * server may have saved the ticket all the same, so the list is checked first.
 */
export const TICKET_REPLY_LOST =
  "Jawaban dari server tidak diterima, kemungkinan koneksi terputus. Isian Anda tidak hilang — cek dulu di daftar tiket, dan kirim lagi hanya bila tiketnya belum ada.";

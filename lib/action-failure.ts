/**
 * What a ticket action says when something nobody planned for fails.
 *
 * The raw error names tables and columns and tells staff nothing they can act
 * on, so it goes to the server log only. What the screen must settle is whether
 * trying again is safe. Creating a ticket has its own wording
 * (lib/ticket-create-error), a file store that does not answer its own too
 * (`storageFailedMessage`).
 */

/** It failed before anything was written: trying again is safe. */
export function notSavedMessage(what: string): string {
  return `${what} belum tersimpan karena ada gangguan di server. Coba lagi sebentar lagi. Bila tetap gagal, hubungi admin.`;
}

/**
 * It failed while writing. The writes are not one transaction, so part of them
 * may stand, and repeating them blindly counts twice: a second cancel adds a
 * second failed ticket to the technician.
 */
export function checkFirstMessage(what: string): string {
  return `Ada gangguan di server saat menyimpan ${what}, dan sebagian mungkin sudah tersimpan. Muat ulang halaman ini dan cek dulu sebelum mencoba lagi. Bila tidak sesuai, kabari admin.`;
}

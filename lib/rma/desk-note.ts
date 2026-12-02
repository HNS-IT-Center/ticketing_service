import { isAdminRole } from "@/lib/admin-roles";

/**
 * "Keterangan" on an RMA case: the desk's running note, changed at any time
 * and at any stage — closed cases included (owner, 2026-12-02). Stage notes
 * (RmaEvent.note) are written only with a transition, so they cannot carry
 * "baut sedang dicarikan di toko terdekat" while the case sits still.
 *
 * Internal like the other desk fields: never on the public page.
 */

export const DESK_NOTE_MAX = 2000;

/** RMA, Administrator and Owner — the people who move the case. */
export function mayEditDeskNote(role: string): boolean {
  return role === "RMA" || isAdminRole(role);
}

export type DeskNoteCheck = { ok: true; note: string | null } | { ok: false; error: string };

/** Trimmed text, or null to clear it. Line breaks are kept. */
export function validateDeskNote(role: string, raw: unknown): DeskNoteCheck {
  if (!mayEditDeskNote(role)) return { ok: false, error: "Hanya RMA atau Admin yang bisa mengubah keterangan." };
  const text = typeof raw === "string" ? raw.replace(/\r\n/g, "\n").trim() : "";
  if (text.length > DESK_NOTE_MAX) return { ok: false, error: `Keterangan maksimal ${DESK_NOTE_MAX} karakter.` };
  return { ok: true, note: text || null };
}

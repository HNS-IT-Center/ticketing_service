/**
 * Proof files uploaded with a status change are named
 * `{prefix}_{ticket_code}_{name}.ext` (see updateTicketStatusAction). The three
 * ticket detail pages split them from ordinary attachments by that prefix —
 * one copy here instead of one per page.
 */
export const PROOF_PREFIXES = ["work-proof", "courier-proof", "pickup-proof", "delivery-proof", "cancel-proof"] as const;
export type ProofKind = (typeof PROOF_PREFIXES)[number];

export function proofKindOf(url: string): ProofKind | null {
  const filename = url.split("/").pop()?.split("?")[0] ?? "";
  return PROOF_PREFIXES.find((p) => filename.startsWith(p)) ?? null;
}

/** The file's own name, from its URL. */
export function fileNameOf(url: string): string {
  return url.split("/").pop()?.split("?")[0] ?? "file";
}

/** What an ordinary attachment is, as a short label; null for a plain file. */
export type AttachmentLabel = "Quotation" | "Foto Komponen" | "Nota" | "Foto Unit" | "Sebelum Dirakit" | "Revisi Rakitan";

/**
 * The label shown on an attachment (owner, 2026-12-17: every photo says what
 * it is, as the proof cards already did). By its kind, else by the stored file
 * name: First Build and Sales' revisions are kept in the attachments too.
 */
export function attachmentLabelOf(a: { file_url: string; kind?: string | null }): AttachmentLabel | null {
  switch (a.kind) {
    case "quotation":
      return "Quotation";
    case "build_photo":
      return "Foto Komponen";
    case "invoice":
      return "Nota";
    case "unit_photo":
      return "Foto Unit";
  }
  const name = decodeURIComponent(fileNameOf(a.file_url));
  if (name.startsWith("first-build_")) return "Sebelum Dirakit";
  if (/^revision-\d+_/.test(name)) return "Revisi Rakitan";
  return null;
}

/**
 * Proof files uploaded with a status change are named
 * `{prefix}_{ticket_code}_{name}.ext` (see updateTicketStatusAction). The three
 * ticket detail pages split them from ordinary attachments by that prefix —
 * one copy here instead of one per page.
 */
export const PROOF_PREFIXES = ["work-proof", "courier-proof", "pickup-proof", "delivery-proof", "cancel-proof"] as const;
type ProofPrefix = (typeof PROOF_PREFIXES)[number];
export type ProofKind = ProofPrefix | "payment-proof";

export function proofKindOf(url: string): ProofPrefix | null {
  const filename = url.split("/").pop()?.split("?")[0] ?? "";
  return PROOF_PREFIXES.find((p) => filename.startsWith(p)) ?? null;
}

/** The file's own name, from its URL. */
export function fileNameOf(url: string): string {
  return url.split("/").pop()?.split("?")[0] ?? "file";
}

export type ProofFile = {
  id: string;
  file_url: string;
  file_type: string;
  created_at?: Date | string;
  /** What it proves, where the file name does not say it. */
  proof?: ProofKind;
};

/**
 * Every proof of a ticket: the files technicians send with a status change,
 * then the handover photos from the admin panel. Those two are columns of the
 * ticket, not attachments (app/actions/delivery.ts), and stay that way: the
 * customer's page shows attachments, and one of them is a payment receipt.
 */
export function proofsOf(ticket: {
  attachments: readonly ProofFile[];
  payment_proof_url: string | null;
  progress_proof_url: string | null;
}): ProofFile[] {
  return [
    ...ticket.attachments.filter((a) => proofKindOf(a.file_url)),
    ...handoverPhoto("payment-proof", ticket.payment_proof_url),
    ...handoverPhoto("pickup-proof", ticket.progress_proof_url),
  ];
}

function handoverPhoto(proof: ProofKind, url: string | null): ProofFile[] {
  if (!url) return [];
  // Stored as `{type}_proof-{milliseconds}-{random}.{ext}`; an older name
  // carries no time.
  const uploadedAt = /_proof-(\d{13})-/.exec(fileNameOf(url))?.[1];
  return [
    {
      id: proof,
      file_url: url,
      file_type: "image",
      created_at: uploadedAt ? new Date(Number(uploadedAt)) : undefined,
      proof,
    },
  ];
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

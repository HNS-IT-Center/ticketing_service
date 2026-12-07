import type { AttachmentKind, FileType, RmaStatus } from "@prisma/client";

/**
 * "Kirim ke Vendor" on an RMA case (owner, 2026-12-07): the claim sent to the
 * vendor on WhatsApp or by e-mail, with the technician's photos and videos.
 *
 * A wa.me or mailto: link carries text only, never a file. So the files travel
 * two ways: shared from the phone itself (the share sheet, Android), and as one
 * link in the message, /v/[code], to a page showing them. That page — and this
 * message — carry no customer name, phone or address (owner's call), and none
 * of the desk's internal fields. Pure: no database, no clock, no browser.
 */

/** Stages where the case is with the vendor, so there is something to send or chase. */
export const VENDOR_SEND_STATUSES = [
  "submitted_to_vendor",
  "in_vendor_process",
  "vendor_decided",
] as const satisfies readonly RmaStatus[];

export function offersVendorSend(status: RmaStatus): boolean {
  return (VENDOR_SEND_STATUSES as readonly RmaStatus[]).includes(status);
}

// ── Contact ─────────────────────────────────────────────────────────────────

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

/**
 * The WhatsApp number and e-mail address in a vendor's free-text contact.
 *
 * The vendor list holds one `contact` per vendor, written as the owner's list
 * had it: usually a number starting 62, sometimes an address. A number counts
 * as WhatsApp only when it is an Indonesian mobile (62 8…, 10–15 digits) — the
 * list also holds a hotline (18030161224) and numbers cut short (62874482),
 * which would open a chat with nobody.
 */
export function vendorContactChannels(contact: string | null | undefined): {
  whatsapp: string | null;
  email: string | null;
} {
  const text = (contact ?? "").trim();
  const emailMatch = text.match(EMAIL);
  const email = emailMatch ? emailMatch[0] : null;

  const rest = email ? text.replace(email, " ") : text;
  let whatsapp: string | null = null;
  for (const run of rest.match(/\+?\d[\d\s.-]{6,}\d/g) ?? []) {
    let digits = run.replace(/\D/g, "");
    if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
    else if (digits.startsWith("8")) digits = `62${digits}`;
    if (digits.startsWith("628") && digits.length >= 10 && digits.length <= 15) {
      whatsapp = digits;
      break;
    }
  }
  return { whatsapp, email };
}

/** "+62 819-2700-6000" style, for showing the number the chat will open with. */
export function formatWhatsapp(digits: string): string {
  const local = digits.slice(2);
  const groups = [local.slice(0, 3), local.slice(3, 7), local.slice(7)].filter(Boolean);
  return `+62 ${groups.join("-")}`;
}

export function whatsappHref(whatsapp: string | null, text: string): string {
  return `https://wa.me/${whatsapp ?? ""}?text=${encodeURIComponent(text)}`;
}

export function mailtoHref(email: string, subject: string, body: string): string {
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

// ── Evidence ────────────────────────────────────────────────────────────────

export type EvidenceAttachment = {
  file_url: string;
  file_type: FileType;
  kind: AttachmentKind | null;
};

/** What a ticket file is, read from the name the upload gave it. */
function storedName(url: string): string {
  return url.split(/[?#]/)[0].split("/").pop() ?? "";
}

/**
 * Whether a ticket file goes to the vendor: the technician's photos and videos
 * of the unit, and nothing else.
 *
 * In: photos of the unit at intake (`unit_photo`), the damage evidence of the
 * handover (`rma-damage_…`) and what the technician sent when the desk held the
 * case for it (`rma-hold-evidence_…`). Out: every invoice and receipt — they
 * carry the customer's name — the desk's own refusal photos, and any document.
 * Files without a kind are told apart by the name their upload gave them,
 * because the handover stores its evidence without one.
 */
export function isVendorEvidence(a: EvidenceAttachment): boolean {
  if (a.file_type !== "image" && a.file_type !== "video") return false;
  if (a.kind === "unit_photo") return true;
  if (a.kind !== null) return false;
  return /^rma-(damage|hold-evidence)_/.test(storedName(a.file_url));
}

export function vendorEvidenceLabel(a: EvidenceAttachment): string {
  const media = a.file_type === "video" ? "Video" : "Foto";
  if (a.kind === "unit_photo") return `${media} unit saat diterima`;
  if (storedName(a.file_url).startsWith("rma-hold-evidence_")) return `${media} tambahan teknisi`;
  return `${media} pengecekan teknisi`;
}

/** Labels numbered per kind ("Foto pengecekan teknisi 2"), in the order given. */
export function numberedEvidence<T extends EvidenceAttachment>(items: T[]): (T & { label: string })[] {
  const seen = new Map<string, number>();
  return items.map((a) => {
    const base = vendorEvidenceLabel(a);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...a, label: `${base} ${n}` };
  });
}

// ── Links ───────────────────────────────────────────────────────────────────

export function vendorEvidencePath(code: string): string {
  return `/v/${code}`;
}

/** /v/[code] and /v/[code]/unduh/[id] — the only paths a vendor opens without signing in. */
const VENDOR_EVIDENCE_PATH = /^\/v\/[A-Za-z0-9]{8,32}(\/unduh\/[A-Za-z0-9_-]{1,64})?\/?$/;

export function isVendorEvidencePath(pathname: string): boolean {
  return VENDOR_EVIDENCE_PATH.test(pathname);
}

// ── The message ─────────────────────────────────────────────────────────────

export type VendorMessageKind = "submit" | "follow_up";

export const VENDOR_MESSAGE_KINDS: { kind: VendorMessageKind; label: string }[] = [
  { kind: "submit", label: "Pengajuan klaim" },
  { kind: "follow_up", label: "Tanya perkembangan" },
];

/** The first message while the case has just gone out; a follow-up after that. */
export function defaultMessageKind(status: RmaStatus): VendorMessageKind {
  return status === "submitted_to_vendor" ? "submit" : "follow_up";
}

export type VendorMessageInput = {
  vendorName: string | null;
  rmaCode: string;
  storeName: string | null;
  deviceName: string | null;
  deviceBrand: string | null;
  deviceSn: string | null;
  purchaseDate: Date | null;
  faultDescription: string | null;
  testResult: string | null;
  physicalCondition: string | null;
  /** The vendor's own claim number, once they gave one. */
  supplierClaimNumber: string | null;
  submittedAt: Date | null;
  evidenceUrl: string | null;
  evidenceCount: number;
  senderName: string;
};

function dateText(d: Date): string {
  return d.toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" });
}

function unitText(input: VendorMessageInput): string | null {
  const name = input.deviceName?.trim() || null;
  const brand = input.deviceBrand?.trim() || null;
  if (!name) return brand;
  if (brand && !name.toLowerCase().includes(brand.toLowerCase())) return `${brand} ${name}`;
  return name;
}

function lines(rows: [string, string | null | undefined][]): string[] {
  return rows.filter(([, v]) => v && v.trim()).map(([k, v]) => `${k}: ${v!.trim()}`);
}

function block(title: string, text: string | null): string[] {
  const t = text?.trim();
  return t ? ["", `${title}:`, t] : [];
}

function evidenceBlock(input: VendorMessageInput): string[] {
  if (!input.evidenceUrl) return [];
  const count = input.evidenceCount > 0 ? ` (${input.evidenceCount} file)` : "";
  return ["", `Foto & video bukti pengecekan${count}:`, input.evidenceUrl];
}

function signature(input: VendorMessageInput): string[] {
  const shop = input.storeName ? `HNS IT Center – ${input.storeName}` : "HNS IT Center";
  return ["", "Salam,", input.senderName, `Tim RMA ${shop}`];
}

export function vendorClaimSubject(kind: VendorMessageKind, input: VendorMessageInput): string {
  const unit = unitText(input);
  const head = kind === "submit" ? "Pengajuan Klaim Garansi" : "Perkembangan Klaim Garansi";
  return [head, input.rmaCode, unit, input.deviceSn ? `SN ${input.deviceSn}` : null].filter(Boolean).join(" – ");
}

export function vendorClaimMessage(kind: VendorMessageKind, input: VendorMessageInput): string {
  const greeting = input.vendorName?.trim() ? `Halo ${input.vendorName.trim()},` : "Halo,";
  const facts = lines([
    ["No. RMA", input.rmaCode],
    ["No. Klaim", input.supplierClaimNumber],
    ["Unit", unitText(input)],
    ["Serial Number", input.deviceSn],
    ["Tanggal Pembelian", input.purchaseDate ? dateText(input.purchaseDate) : null],
    ...(kind === "follow_up" ? ([["Diajukan", input.submittedAt ? dateText(input.submittedAt) : null]] as [string, string | null][]) : []),
  ]);

  if (kind === "submit") {
    return [
      greeting,
      "",
      "Kami dari HNS IT Center ingin mengajukan klaim garansi untuk unit berikut:",
      "",
      ...facts,
      ...block("Keluhan", input.faultDescription),
      ...block("Hasil pengecekan teknisi", input.testResult),
      ...block("Kondisi fisik", input.physicalCondition),
      ...evidenceBlock(input),
      "",
      "Mohon informasi proses klaim dan nomor klaimnya. Terima kasih.",
      ...signature(input),
    ].join("\n");
  }

  return [
    greeting,
    "",
    "Kami dari HNS IT Center ingin menanyakan perkembangan klaim garansi berikut:",
    "",
    ...facts,
    ...evidenceBlock(input),
    "",
    "Mohon informasi status terbarunya. Terima kasih.",
    ...signature(input),
  ].join("\n");
}

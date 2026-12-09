import type { DeviceType, RmaDecision, RmaHoldReason, RmaStatus, UnitOwnership } from "@prisma/client";
import { isRmaHoldReason } from "@/lib/rma/hold-reason";
import { normalizePhone } from "@/lib/ticket-edit";

/**
 * Klaim langsung (owner, 2026-12-09): a warranty claim opened by the RMA desk
 * itself, without a technician examining it first. Two uses: moving the claims
 * still in progress from the desk's old spreadsheet into the web, with their
 * real dates, and a stock unit found faulty in the warehouse.
 *
 * The rule the owner set: only what is needed to place the claim is required
 * — the unit's name, the stage it is at, and (for "Keputusan Keluar") the
 * decision. Everything else may be filled in later from the case page, and the
 * desk is never held up for it.
 *
 * Pure: the action loads and writes, the tests need no database.
 */

/** The stages a claim can be entered at — every open one. */
export const DIRECT_CLAIM_STAGES = [
  "pending_verification",
  "verified",
  "on_hold",
  "submitted_to_vendor",
  "in_vendor_process",
  "vendor_decided",
] as const satisfies readonly RmaStatus[];
export type DirectClaimStage = (typeof DIRECT_CLAIM_STAGES)[number];

export function isDirectClaimStage(v: string): v is DirectClaimStage {
  return (DIRECT_CLAIM_STAGES as readonly string[]).includes(v);
}

/** Stages at which the unit has gone to a vendor, so a vendor and a sending date belong to it. */
const AT_VENDOR: readonly RmaStatus[] = ["submitted_to_vendor", "in_vendor_process", "vendor_decided", "unit_received"];
export function stageIsAtVendor(stage: RmaStatus): boolean {
  return AT_VENDOR.includes(stage);
}

/** The device categories offered, in the words of the counter. */
export const DIRECT_CLAIM_DEVICES: readonly { value: DeviceType; label: string }[] = [
  { value: "Laptop_Office", label: "Laptop" },
  { value: "PC_Office", label: "PC" },
  { value: "Printer", label: "Printer" },
  { value: "Other_Device", label: "Lainnya (monitor, aksesoris, part…)" },
];
const DEVICE_TYPES = new Set<string>(DIRECT_CLAIM_DEVICES.map((d) => d.value));

/**
 * The name a customer-owned claim carries until the desk knows it. Never left
 * empty: a claim with no customer name is read as store stock everywhere
 * (lib/ticket-party.ts), and that would mislabel it.
 */
export const MISSING_CUSTOMER_NAME = "Customer belum diisi";

export function customerNameMissing(name: string | null | undefined): boolean {
  const n = (name ?? "").trim();
  return !n || n === MISSING_CUSTOMER_NAME;
}

/** Nothing earlier than this is accepted as a date: a typo, not an old claim. */
export const EARLIEST_CLAIM_DAY = "2024-01-01";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const WIB_OFFSET_MS = 7 * 3600_000;
const MAX_CODE = 191;
const MAX_TEXT = 2000;

/** "YYYY-MM-DD" of an instant, in WIB. */
export function wibDay(t: number): string {
  return new Date(t + WIB_OFFSET_MS).toISOString().slice(0, 10);
}

/** "YYMM" of an instant, in WIB — the month in an RMA code. */
export function wibYymm(t: Date): string {
  const d = wibDay(t.getTime());
  return `${d.slice(2, 4)}${d.slice(5, 7)}`;
}

/** Midnight of a WIB day, as an instant. */
function wibDayStart(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00Z`) - WIB_OFFSET_MS);
}

export type DirectClaimInput = Partial<Record<
  | "stage"
  | "unit_ownership"
  | "device_type"
  | "device_name"
  | "device_sn"
  | "accessories"
  | "fault_description"
  | "physical_condition"
  | "customer_name"
  | "customer_phone"
  | "stock_origin"
  | "stock_transfer_number"
  | "vendor_rma_number"
  | "customer_ticket_number"
  | "shipping_tracking"
  | "hold_reason_code"
  | "hold_reason"
  | "decision"
  | "decision_notes"
  | "replacement_sn"
  | "legacy_claim_code"
  | "desk_note"
  | "claim_date"
  | "submitted_date"
  | "decided_date",
  string | null
>>;

export type DirectClaimDates = {
  /** When the claim came in: the ticket's and the case's creation. */
  claimAt: Date;
  /** Sent to the vendor; null when not there yet, or when the date is not known. */
  submittedAt: Date | null;
  /** The vendor's decision; same. */
  decidedAt: Date | null;
  /** When the case entered the stage it is entered at: its one history step. */
  stageAt: Date;
};

export type DirectClaim = {
  stage: DirectClaimStage;
  ownership: UnitOwnership;
  deviceType: DeviceType;
  deviceName: string | null;
  deviceSn: string | null;
  accessories: string | null;
  faultDescription: string | null;
  physicalCondition: string | null;
  customerName: string | null;
  customerPhone: string | null;
  stockOrigin: string | null;
  stockTransferNumber: string | null;
  vendorRmaNumber: string | null;
  customerTicketNumber: string | null;
  shippingTracking: string | null;
  holdReasonCode: RmaHoldReason | null;
  holdReason: string | null;
  decision: RmaDecision | null;
  decisionNotes: string | null;
  replacementSn: string | null;
  legacyClaimCode: string | null;
  deskNote: string | null;
  dates: DirectClaimDates;
};

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const DECISIONS: readonly RmaDecision[] = ["repaired", "replaced", "refund", "rejected"];

const line = (v: string | null | undefined): string | null => {
  const t = (v ?? "").replace(/\s+/g, " ").trim();
  return t || null;
};
const text = (v: string | null | undefined): string | null => {
  const t = (v ?? "").replace(/\r\n/g, "\n").trim();
  return t || null;
};

/** A short field, checked against its column. */
function code(v: string | null | undefined, label: string): ParseResult<string | null> {
  const t = line(v);
  if (t && t.length > MAX_CODE) return { ok: false, error: `${label} terlalu panjang (maksimal ${MAX_CODE} karakter).` };
  return { ok: true, value: t };
}
function longText(v: string | null | undefined, label: string): ParseResult<string | null> {
  const t = text(v);
  if (t && t.length > MAX_TEXT) return { ok: false, error: `${label} maksimal ${MAX_TEXT} karakter.` };
  return { ok: true, value: t };
}

/**
 * A typed day, as the instant it stands for. Blank is null. Today counts as
 * now — a claim entered today is not stamped midnight; a past day as its WIB
 * midnight, because the hour was never recorded.
 */
function readDay(raw: string | null | undefined, label: string, now: number): ParseResult<Date | null> {
  const day = (raw ?? "").trim();
  if (!day) return { ok: true, value: null };
  if (!DAY.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) return { ok: false, error: `${label} tidak valid.` };
  const today = wibDay(now);
  if (day > today) return { ok: false, error: `${label} tidak boleh di masa depan.` };
  if (day < EARLIEST_CLAIM_DAY) return { ok: false, error: `${label} terlalu lama (paling awal ${EARLIEST_CLAIM_DAY}).` };
  return { ok: true, value: day === today ? new Date(now) : wibDayStart(day) };
}

/**
 * The claim's dates. Without the back-dating permission every date is now —
 * the claim is being recorded as it happens. With it, the typed days are kept,
 * and one not known stays empty rather than being invented.
 */
export function readDirectClaimDates(
  input: Pick<DirectClaimInput, "claim_date" | "submitted_date" | "decided_date">,
  stage: DirectClaimStage,
  opts: { now: number; mayBackdate: boolean },
): ParseResult<DirectClaimDates> {
  const now = new Date(opts.now);
  const atVendor = stageIsAtVendor(stage);
  const decided = stage === "vendor_decided";
  if (!opts.mayBackdate) {
    return {
      ok: true,
      value: { claimAt: now, submittedAt: atVendor ? now : null, decidedAt: decided ? now : null, stageAt: now },
    };
  }
  const claim = readDay(input.claim_date, "Tanggal klaim", opts.now);
  if (!claim.ok) return claim;
  const submitted = atVendor ? readDay(input.submitted_date, "Tanggal kirim ke vendor", opts.now) : { ok: true as const, value: null };
  if (!submitted.ok) return submitted;
  const decision = decided ? readDay(input.decided_date, "Tanggal keputusan vendor", opts.now) : { ok: true as const, value: null };
  if (!decision.ok) return decision;

  const claimAt = claim.value ?? now;
  if (submitted.value && submitted.value < claimAt) {
    return { ok: false, error: "Tanggal kirim ke vendor tidak boleh sebelum tanggal klaim." };
  }
  if (decision.value && decision.value < (submitted.value ?? claimAt)) {
    return {
      ok: false,
      error: submitted.value
        ? "Tanggal keputusan vendor tidak boleh sebelum tanggal kirim ke vendor."
        : "Tanggal keputusan vendor tidak boleh sebelum tanggal klaim.",
    };
  }
  const stageAt = decision.value ?? submitted.value ?? claimAt;
  return { ok: true, value: { claimAt, submittedAt: submitted.value, decidedAt: decision.value, stageAt } };
}

/**
 * The new-claim form, cleaned and checked. The unit's name may instead come
 * from the catalogue — the action checks that one of the two is there.
 */
export function parseDirectClaim(input: DirectClaimInput, opts: { now: number; mayBackdate: boolean }): ParseResult<DirectClaim> {
  const stage = (input.stage ?? "").trim();
  if (!isDirectClaimStage(stage)) return { ok: false, error: "Pilih tahap klaim saat ini." };

  const ownership = (input.unit_ownership ?? "").trim();
  if (ownership !== "customer" && ownership !== "store_stock") return { ok: false, error: "Pilih Klaim User atau Klaim Toko." };

  const deviceType = (input.device_type ?? "").trim() || "Other_Device";
  if (!DEVICE_TYPES.has(deviceType)) return { ok: false, error: "Jenis perangkat tidak dikenal." };

  const rawHold = (input.hold_reason_code ?? "").trim();
  if (rawHold && !isRmaHoldReason(rawHold)) return { ok: false, error: "Kategori alasan ditahan tidak dikenal." };
  const holdReasonCode: RmaHoldReason | null = stage === "on_hold" ? ((rawHold || "other") as RmaHoldReason) : null;

  const rawDecision = (input.decision ?? "").trim();
  let decision: RmaDecision | null = null;
  if (stage === "vendor_decided") {
    if (!(DECISIONS as readonly string[]).includes(rawDecision)) {
      return { ok: false, error: "Pilih keputusan vendor (diperbaiki, diganti, refund, atau ditolak)." };
    }
    decision = rawDecision as RmaDecision;
  }

  const fields = {
    deviceName: longText(input.device_name, "Nama barang"),
    deviceSn: code(input.device_sn, "Serial number"),
    accessories: longText(input.accessories, "Kelengkapan"),
    faultDescription: longText(input.fault_description, "Keterangan kerusakan"),
    physicalCondition: longText(input.physical_condition, "Kondisi fisik"),
    customerName: code(input.customer_name, "Nama customer"),
    customerPhone: code(input.customer_phone, "Nomor HP"),
    stockOrigin: longText(input.stock_origin, "Asal stok"),
    stockTransferNumber: code(input.stock_transfer_number, "Nomor pemindahan stok"),
    vendorRmaNumber: code(input.vendor_rma_number, "Nomor klaim pemasok"),
    customerTicketNumber: code(input.customer_ticket_number, "Nomor tiket user"),
    shippingTracking: code(input.shipping_tracking, "Nomor resi"),
    holdReason: longText(input.hold_reason, "Alasan ditahan"),
    decisionNotes: longText(input.decision_notes, "Catatan keputusan"),
    replacementSn: code(input.replacement_sn, "Serial number pengganti"),
    legacyClaimCode: code(input.legacy_claim_code, "Kode klaim lama"),
    deskNote: longText(input.desk_note, "Keterangan"),
  };
  const values: Record<string, string | null> = {};
  for (const [key, r] of Object.entries(fields)) {
    if (!r.ok) return r;
    values[key] = r.value;
  }

  const dates = readDirectClaimDates(input, stage, opts);
  if (!dates.ok) return dates;

  const store = ownership === "store_stock";
  const atVendor = stageIsAtVendor(stage);
  return {
    ok: true,
    value: {
      stage,
      ownership,
      deviceType: deviceType as DeviceType,
      deviceName: values.deviceName,
      deviceSn: values.deviceSn,
      accessories: values.accessories,
      faultDescription: values.faultDescription,
      physicalCondition: values.physicalCondition,
      // A store-stock unit has no customer; whatever was typed is dropped.
      customerName: store ? null : values.customerName,
      customerPhone: store ? null : normalizePhone(values.customerPhone),
      stockOrigin: store ? values.stockOrigin : null,
      stockTransferNumber: store ? values.stockTransferNumber : null,
      // Only the vendor stages carry the vendor's numbers.
      vendorRmaNumber: atVendor && store ? values.vendorRmaNumber : null,
      customerTicketNumber: atVendor && !store ? values.customerTicketNumber : null,
      shippingTracking: atVendor ? values.shippingTracking : null,
      holdReasonCode,
      holdReason: stage === "on_hold" ? values.holdReason : null,
      decision,
      decisionNotes: decision ? values.decisionNotes : null,
      replacementSn: decision === "replaced" ? values.replacementSn : null,
      legacyClaimCode: values.legacyClaimCode,
      deskNote: values.deskNote,
      dates: dates.value,
    },
  };
}

/** The line written as the case's first history step, and to Log Aktivitas. */
export function directClaimNote(args: { rmaCode: string; legacyClaimCode: string | null; backdated: boolean }): string {
  const parts = [`Klaim langsung di RMA (${args.rmaCode}), tanpa pemeriksaan teknisi`];
  if (args.legacyClaimCode) parts.push(`kode klaim lama ${args.legacyClaimCode}`);
  if (args.backdated) parts.push("tanggal sesuai catatan lama");
  return parts.join(" · ");
}

// ── What a klaim langsung still lacks ──────────────────────────────────────

export type DirectClaimState = {
  status: RmaStatus;
  unit_ownership: UnitOwnership;
  stock_origin: string | null;
  stock_transfer_number: string | null;
  vendor_name: string | null;
  vendor_rma_number: string | null;
  submitted_at: Date | null;
  decided_at: Date | null;
  decision: RmaDecision | null;
  ticket: {
    customer_name: string | null;
    customer_phone: string | null;
    device_sn: string | null;
    device_sku: string | null;
  };
};

/**
 * What the desk can still fill in, in the order the case page lists it. Only
 * facts the case would carry had it come through a technician; photos, the
 * test result and the technician's recommendation never existed for these and
 * are not asked for.
 */
export function directClaimMissing(c: DirectClaimState): string[] {
  const missing: string[] = [];
  const blank = (v: string | null | undefined) => !(v ?? "").trim();
  const store = c.unit_ownership === "store_stock";
  if (!store && customerNameMissing(c.ticket.customer_name)) missing.push("Nama customer");
  if (!store && blank(c.ticket.customer_phone)) missing.push("Nomor HP customer");
  if (blank(c.ticket.device_sn)) missing.push("Serial number");
  if (blank(c.ticket.device_sku)) missing.push("Kode barang Accurate");
  if (store && blank(c.stock_origin)) missing.push("Asal stok");
  if (store && blank(c.stock_transfer_number)) missing.push("Nomor pemindahan stok");
  const wentOut = stageIsAtVendor(c.status) || (c.status === "closed" && c.decision !== null);
  if (wentOut && blank(c.vendor_name)) missing.push("Vendor");
  if (wentOut && store && blank(c.vendor_rma_number)) missing.push("Nomor klaim pemasok");
  if (wentOut && !c.submitted_at) missing.push("Tanggal kirim ke vendor");
  if (c.decision !== null && !c.decided_at) missing.push("Tanggal keputusan vendor");
  return missing;
}

// ── "Lengkapi data" on a klaim langsung ────────────────────────────────────

export type DirectClaimUpdateInput = Partial<Record<
  | "customer_name"
  | "customer_phone"
  | "device_sn"
  | "stock_origin"
  | "stock_transfer_number"
  | "vendor_rma_number"
  | "customer_ticket_number"
  | "shipping_tracking"
  | "legacy_claim_code"
  | "claim_date"
  | "submitted_date"
  | "decided_date",
  string | null
>>;

export type DirectClaimUpdate = {
  ticket: { customer_name?: string; customer_phone?: string | null; device_sn?: string | null; created_at?: Date };
  rmaCase: {
    stock_origin?: string | null;
    stock_transfer_number?: string | null;
    vendor_rma_number?: string | null;
    customer_ticket_number?: string | null;
    shipping_tracking?: string | null;
    legacy_claim_code?: string | null;
    submitted_at?: Date;
    decided_at?: Date;
  };
};

/**
 * The "Lengkapi data" form. A field the form did not send is left alone; one
 * sent empty is cleared — except the dates, which are only ever set (and only
 * with the back-dating permission): an empty date box means "not changing it".
 */
export function parseDirectClaimUpdate(
  input: DirectClaimUpdateInput,
  ctx: {
    now: number;
    mayBackdate: boolean;
    ownership: UnitOwnership;
    status: RmaStatus;
    hasDecision: boolean;
    claimAt: Date;
    submittedAt: Date | null;
  },
): ParseResult<DirectClaimUpdate> {
  const out: DirectClaimUpdate = { ticket: {}, rmaCase: {} };
  const has = (k: keyof DirectClaimUpdateInput) => input[k] !== undefined && input[k] !== null;
  const store = ctx.ownership === "store_stock";

  if (!store && has("customer_name")) {
    const r = code(input.customer_name, "Nama customer");
    if (!r.ok) return r;
    out.ticket.customer_name = r.value ?? MISSING_CUSTOMER_NAME;
  }
  if (!store && has("customer_phone")) {
    const r = code(input.customer_phone, "Nomor HP");
    if (!r.ok) return r;
    out.ticket.customer_phone = normalizePhone(r.value);
  }
  if (has("device_sn")) {
    const r = code(input.device_sn, "Serial number");
    if (!r.ok) return r;
    out.ticket.device_sn = r.value;
  }
  if (store && has("stock_origin")) {
    const r = longText(input.stock_origin, "Asal stok");
    if (!r.ok) return r;
    out.rmaCase.stock_origin = r.value;
  }
  const codes = [
    ["stock_transfer_number", "Nomor pemindahan stok", store],
    ["vendor_rma_number", "Nomor klaim pemasok", store],
    ["customer_ticket_number", "Nomor tiket user", !store],
    ["shipping_tracking", "Nomor resi", true],
    ["legacy_claim_code", "Kode klaim lama", true],
  ] as const;
  for (const [key, label, applies] of codes) {
    if (!applies || !has(key)) continue;
    const r = code(input[key], label);
    if (!r.ok) return r;
    out.rmaCase[key] = r.value;
  }

  if (ctx.mayBackdate) {
    const claim = readDay(input.claim_date, "Tanggal klaim", ctx.now);
    if (!claim.ok) return claim;
    const wentOut = stageIsAtVendor(ctx.status) || (ctx.status === "closed" && ctx.hasDecision);
    const submitted = wentOut ? readDay(input.submitted_date, "Tanggal kirim ke vendor", ctx.now) : { ok: true as const, value: null };
    if (!submitted.ok) return submitted;
    const decided = ctx.hasDecision ? readDay(input.decided_date, "Tanggal keputusan vendor", ctx.now) : { ok: true as const, value: null };
    if (!decided.ok) return decided;
    const claimAt = claim.value ?? ctx.claimAt;
    const submittedAt = submitted.value ?? ctx.submittedAt;
    if (submittedAt && submittedAt < claimAt) return { ok: false, error: "Tanggal kirim ke vendor tidak boleh sebelum tanggal klaim." };
    if (decided.value && decided.value < (submittedAt ?? claimAt)) {
      return { ok: false, error: "Tanggal keputusan vendor tidak boleh sebelum tanggal kirim / tanggal klaim." };
    }
    if (claim.value) out.ticket.created_at = claim.value;
    if (submitted.value) out.rmaCase.submitted_at = submitted.value;
    if (decided.value) out.rmaCase.decided_at = decided.value;
  }
  return { ok: true, value: out };
}

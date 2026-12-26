"use server";

import { randomBytes } from "crypto";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { db } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { accessFor } from "@/lib/access-server";
import { logActivity } from "@/lib/activity";
import { canActOnRma } from "@/lib/rma/state-machine";
import { allocateRmaCode, isRmaCodeCollision, rmaCodePrefix } from "@/lib/rma/code";
import { claimVendorId, resolveClaimVendor } from "@/lib/rma/claim-vendor";
import {
  MISSING_CUSTOMER_NAME,
  directClaimNote,
  parseDirectClaim,
  parseDirectClaimUpdate,
  stageIsAtVendor,
  type DirectClaimInput,
  type DirectClaimUpdateInput,
} from "@/lib/rma/direct-claim";
import { nextStoreTicketCode, isTicketCodeCollision } from "@/lib/ticket-code";
import { newPublicShortCode } from "@/lib/short-code";
import { storageKeyFromUrl } from "@/lib/r2";
import { plainTextToNotesHtml } from "@/lib/plain-text";
import { CatalogUnavailableError, getCatalogItem } from "@/lib/catalog/hns-data";
import { NO_STOCK, type CatalogItem } from "@/lib/catalog/items";
import { catalogBrand } from "@/lib/catalog/brand";
import { MAX_UNIT_PHOTOS } from "@/lib/attachment-kind";
import { rmaStatusDisplay } from "@/lib/status-display";

/**
 * Klaim langsung (owner, 2026-12-09): the RMA desk opens a warranty claim
 * itself, without a technician — rules in lib/rma/direct-claim.ts.
 *
 * Who: RMA, Admin, Owner (the roles that drive a case) holding the page in
 * Role & Izin; back-dated only with "Isi tanggal mundur". No technician is on
 * the ticket and its points are taken off at creation, so it earns nothing for
 * anyone, now or if someone later assigns a technician. No notification is
 * sent: the desk is the one recording it.
 */

/** The store used when the store a claim came from is not known. */
const UNKNOWN_STORE_CODE = "GKL";
const MAX_INVOICE_FILES = 3;
const POINTS_OFF_REASON = "Klaim langsung di RMA — tanpa pemeriksaan teknisi.";

const field = (formData: FormData, key: string): string | null => {
  const v = formData.get(key);
  return typeof v === "string" ? v : null;
};

/** Files the browser uploaded to temp storage, accepted only from this user's own temp folder. */
function ownTempUrls(formData: FormData, key: string, userId: string): string[] | null {
  const urls = (formData.getAll(key) as string[]).filter((u) => typeof u === "string" && u);
  const prefix = `temp/${userId}/`;
  return urls.every((u) => storageKeyFromUrl(u)?.startsWith(prefix)) ? urls : null;
}

function fileTypeOf(url: string): "image" | "video" | "pdf" {
  const ext = url.split("?")[0].split(".").pop()?.toLowerCase() ?? "";
  if (["jpg", "jpeg", "png", "gif", "webp", "heic", "heif"].includes(ext)) return "image";
  if (["mp4", "webm", "mov", "avi", "m4v", "3gp"].includes(ext)) return "video";
  return "pdf";
}

async function directClaimAccess(): Promise<
  { error: string } | { session: Awaited<ReturnType<typeof requireSession>>; mayBackdate: boolean }
> {
  const session = await requireSession();
  if (!canActOnRma(session.role)) return { error: "Hanya tim RMA, Admin, dan Owner yang dapat membuat klaim langsung." };
  const access = await accessFor(session.userId);
  if (!access.can("page_rma_direct_claim")) return { error: "Anda belum diberi akses Klaim Langsung. Minta Owner mencentangnya di Role & Izin." };
  return { session, mayBackdate: access.can("rma_backdate") };
}

export async function createDirectClaimAction(
  formData: FormData,
): Promise<{ error: string } | { success: true; rmaCaseId: string; rmaCode: string; ticketCode: string }> {
  try {
    const gate = await directClaimAccess();
    if ("error" in gate) return { error: gate.error };
    const { session, mayBackdate } = gate;
    const now = Date.now();

    const input: DirectClaimInput = Object.fromEntries(
      [
        "stage", "unit_ownership", "device_type", "device_name", "device_sn", "accessories", "fault_description",
        "physical_condition", "customer_name", "customer_phone", "stock_origin", "stock_transfer_number",
        "vendor_rma_number", "customer_ticket_number", "shipping_tracking", "hold_reason_code", "hold_reason",
        "decision", "decision_notes", "replacement_sn", "legacy_claim_code", "desk_note", "claim_date",
        "submitted_date", "decided_date",
      ].map((k) => [k, field(formData, k)]),
    );
    const parsed = parseDirectClaim(input, { now, mayBackdate });
    if (!parsed.ok) return { error: parsed.error };
    const claim = parsed.value;

    // ── The unit: from the catalogue (re-read by id) or typed ──
    const catalogRaw = (field(formData, "device_catalog_item_id") ?? "").trim();
    let catalog: CatalogItem | null = null;
    if (catalogRaw) {
      const id = Number(catalogRaw);
      if (!Number.isInteger(id) || id <= 0) return { error: "Unit dari katalog tidak valid." };
      try {
        catalog = await getCatalogItem(id, NO_STOCK);
      } catch (err) {
        if (!(err instanceof CatalogUnavailableError)) throw err;
        return { error: "Katalog barang sedang tidak dapat dihubungi. Hapus pilihan katalog dan ketik nama barang." };
      }
      if (!catalog) return { error: "Barang tidak ditemukan di katalog." };
    }
    if (!catalog && !claim.deviceName) return { error: "Nama barang wajib diisi." };

    // ── Where it came from; Gudang Klaim when nobody knows ──
    const storeId = (field(formData, "store_location_id") ?? "").trim();
    const store = await db.storeLocation.findFirst({
      where: storeId ? { id: storeId } : { code: UNKNOWN_STORE_CODE },
      select: { id: true, code: true, name: true },
    });
    if (!store) return { error: storeId ? "Toko tidak ditemukan." : "Lokasi Gudang Klaim belum ada. Jalankan migration klaim langsung." };

    // ── The vendor, at a vendor stage only ──
    const vendor = stageIsAtVendor(claim.stage) ? await resolveClaimVendor(formData) : null;
    if (vendor && "error" in vendor) return { error: vendor.error };

    // ── Files uploaded beforehand, from this user's own temp folder ──
    const unitPhotos = ownTempUrls(formData, "unit_photo_urls", session.userId);
    const invoices = ownTempUrls(formData, "invoice_urls", session.userId);
    if (!unitPhotos || !invoices) return { error: "Lampiran tidak dikenal. Unggah ulang filenya." };
    if (unitPhotos.length > MAX_UNIT_PHOTOS) return { error: `Maksimal ${MAX_UNIT_PHOTOS} foto / video unit.` };
    if (unitPhotos.some((u) => fileTypeOf(u) === "pdf")) return { error: "Foto unit harus berupa gambar atau video." };
    if (invoices.length > MAX_INVOICE_FILES) return { error: `Maksimal ${MAX_INVOICE_FILES} file nota.` };
    if (invoices.some((u) => fileTypeOf(u) === "video")) return { error: "Nota harus berupa foto atau PDF." };

    // Only after every check: a new vendor typed in joins the list.
    const vendorId = vendor ? await claimVendorId(vendor) : null;

    const { dates } = claim;
    const store_stock = claim.ownership === "store_stock";
    const backdated = mayBackdate && dates.claimAt.getTime() < now - 60_000;
    let ticketCode = await nextStoreTicketCode(store.code, "warranty_claim");
    let created: { ticketId: string; rmaCaseId: string; rmaCode: string } | null = null;

    for (let attempt = 0; attempt < 10 && created === null; attempt++) {
      try {
        created = await db.$transaction(async (tx) => {
          const rmaCode = await allocateRmaCode(tx, rmaCodePrefix(store.code, dates.claimAt));
          const ticket = await tx.ticket.create({
            data: {
              ticket_code: ticketCode,
              user_id: session.userId,
              ticket_type: "warranty_claim",
              status: "rma_process",
              device_type: claim.deviceType,
              is_for_self: false,
              customer_name: store_stock ? null : (claim.customerName ?? MISSING_CUSTOMER_NAME),
              customer_phone: claim.customerPhone,
              store_location_id: store.id,
              notes: claim.faultDescription ? plainTextToNotesHtml(claim.faultDescription) : null,
              accessories: claim.accessories,
              device_condition: claim.physicalCondition,
              device_name: catalog?.name ?? claim.deviceName,
              device_catalog_item_id: catalog?.id ?? null,
              device_sku: catalog?.sku ?? null,
              device_catalog_category: catalog?.category ?? null,
              device_brand: catalog ? catalogBrand(catalog) : null,
              device_sn: claim.deviceSn,
              // Earns nothing, for anyone (lib/kpi.ts skips it).
              points_excluded_at: new Date(now),
              points_excluded_by: "Sistem",
              points_excluded_reason: POINTS_OFF_REASON,
              points_excluded_points: 0,
              points_excluded_logs: 0,
              public_share_token: randomBytes(24).toString("hex"),
              public_short_code: newPublicShortCode(),
              created_at: dates.claimAt,
            },
            select: { id: true },
          });

          await tx.ticketWarrantyDetail.create({
            data: { ticket_id: ticket.id, unit_ownership: claim.ownership, stock_origin: claim.stockOrigin },
          });

          const rmaCase = await tx.rmaCase.create({
            data: {
              rma_code: rmaCode,
              ticket_id: ticket.id,
              status: claim.stage,
              direct_entry: true,
              legacy_claim_code: claim.legacyClaimCode,
              unit_ownership: claim.ownership,
              stock_origin: claim.stockOrigin,
              stock_transfer_number: claim.stockTransferNumber,
              purchase_invoice_url: invoices[0] ?? null,
              sn_verified: false,
              physical_condition: claim.physicalCondition ?? "",
              fault_description: claim.faultDescription ?? "",
              test_result: "",
              handed_over_by_id: session.userId,
              handed_over_at: dates.claimAt,
              handler_id: session.userId,
              hold_reason_code: claim.holdReasonCode,
              hold_reason: claim.holdReason,
              vendor_id: vendorId,
              vendor_name: vendor?.name ?? null,
              vendor_rma_number: claim.vendorRmaNumber,
              customer_ticket_number: claim.customerTicketNumber,
              shipping_tracking: claim.shippingTracking,
              submitted_at: dates.submittedAt,
              decision: claim.decision,
              decision_notes: claim.decisionNotes,
              replacement_sn: claim.replacementSn,
              decided_at: dates.decidedAt,
              ...(claim.deskNote
                ? { desk_note: claim.deskNote, desk_note_at: new Date(now), desk_note_by_name: session.name }
                : {}),
              created_at: dates.claimAt,
            },
            select: { id: true },
          });

          await tx.rmaEvent.create({
            data: {
              rma_case_id: rmaCase.id,
              from_status: null,
              to_status: claim.stage,
              note: directClaimNote({ rmaCode, legacyClaimCode: claim.legacyClaimCode, backdated }),
              actor_id: session.userId,
              created_at: dates.stageAt,
            },
          });
          await tx.ticketStatusLog.create({
            data: {
              ticket_id: ticket.id,
              old_status: null,
              new_status: "rma_process",
              reason: `Klaim langsung di RMA (${rmaCode})`,
              changed_by: session.userId,
              created_at: dates.claimAt,
            },
          });

          const attachments = [
            ...invoices.map((url) => ({ ticket_id: ticket.id, file_url: url, file_type: fileTypeOf(url), kind: "invoice" as const })),
            ...unitPhotos.map((url) => ({ ticket_id: ticket.id, file_url: url, file_type: fileTypeOf(url), kind: "unit_photo" as const })),
          ];
          if (attachments.length > 0) await tx.ticketAttachment.createMany({ data: attachments });

          return { ticketId: ticket.id, rmaCaseId: rmaCase.id, rmaCode };
        });
      } catch (err) {
        if (isRmaCodeCollision(err)) continue;
        if (isTicketCodeCollision(err)) {
          ticketCode = await nextStoreTicketCode(store.code, "warranty_claim");
          continue;
        }
        throw err;
      }
    }
    if (!created) return { error: "Gagal membuat nomor klaim. Coba lagi." };

    await logActivity(
      session,
      "rma.direct_claim",
      `${created.rmaCode} (${ticketCode}) dibuat langsung di tahap ${rmaStatusDisplay(claim.stage).label}` +
        `${claim.legacyClaimCode ? `, kode lama ${claim.legacyClaimCode}` : ""}` +
        `${backdated ? `, tanggal klaim ${dates.claimAt.toISOString().slice(0, 10)}` : ""}.`,
      { type: "rma_case", id: created.rmaCaseId, label: created.rmaCode },
    );

    revalidatePath("/rma/dashboard");
    revalidatePath("/rma/tickets");
    revalidatePath("/rma/analisa");
    return { success: true as const, rmaCaseId: created.rmaCaseId, rmaCode: created.rmaCode, ticketCode };
  } catch (err) {
    unstable_rethrow(err);
    console.error("[RMA DIRECT CLAIM ERROR]", err);
    return { error: "Gagal menyimpan klaim. Coba lagi." };
  }
}

/**
 * "Lengkapi data" on a klaim langsung's case page: the facts that were not in
 * hand when it was entered. Only on a case opened that way; who and when are
 * the same as for creating one. Conditional on the case still being one, so
 * two people saving at once both land and neither is lost.
 */
export async function updateDirectClaimAction(formData: FormData): Promise<{ error: string } | { success: true; changed: number }> {
  try {
    const gate = await directClaimAccess();
    if ("error" in gate) return { error: gate.error };
    const { session, mayBackdate } = gate;

    const rmaCaseId = field(formData, "rma_case_id");
    if (!rmaCaseId) return { error: "Case tidak ditemukan." };
    const rmaCase = await db.rmaCase.findUnique({
      where: { id: rmaCaseId },
      select: {
        id: true,
        rma_code: true,
        status: true,
        direct_entry: true,
        unit_ownership: true,
        decision: true,
        submitted_at: true,
        vendor_name: true,
        stock_origin: true,
        stock_transfer_number: true,
        vendor_rma_number: true,
        customer_ticket_number: true,
        shipping_tracking: true,
        legacy_claim_code: true,
        ticket: { select: { id: true, ticket_code: true, created_at: true, customer_name: true, customer_phone: true, device_sn: true } },
      },
    });
    if (!rmaCase || !rmaCase.direct_entry) return { error: "Hanya klaim langsung yang dilengkapi dari sini." };

    const input: DirectClaimUpdateInput = Object.fromEntries(
      [
        "customer_name", "customer_phone", "device_sn", "stock_origin", "stock_transfer_number", "vendor_rma_number",
        "customer_ticket_number", "shipping_tracking", "legacy_claim_code", "claim_date", "submitted_date", "decided_date",
      ].map((k) => [k, field(formData, k)]),
    );
    const parsed = parseDirectClaimUpdate(input, {
      now: Date.now(),
      mayBackdate,
      ownership: rmaCase.unit_ownership,
      status: rmaCase.status,
      hasDecision: rmaCase.decision !== null,
      claimAt: rmaCase.ticket.created_at,
      submittedAt: rmaCase.submitted_at,
    });
    if (!parsed.ok) return { error: parsed.error };
    const { ticket, rmaCase: caseData } = parsed.value;

    // The vendor, once the unit has gone out. Left empty, or left as it was
    // (the dialog starts with the current name), it is not touched — so a
    // vendor deactivated since cannot block saving an unrelated field.
    const wentOut = stageIsAtVendor(rmaCase.status) || (rmaCase.status === "closed" && rmaCase.decision !== null);
    const typedVendor = (field(formData, "vendor_name") ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    const vendorChanged = typedVendor !== "" && typedVendor !== (rmaCase.vendor_name ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    const vendor = wentOut && vendorChanged ? await resolveClaimVendor(formData) : null;
    if (vendor && "error" in vendor) return { error: vendor.error };
    const vendorId = vendor ? await claimVendorId(vendor) : null;

    // What changed, old → new, for Log Aktivitas.
    const before: Record<string, unknown> = {
      customer_name: rmaCase.ticket.customer_name,
      customer_phone: rmaCase.ticket.customer_phone,
      device_sn: rmaCase.ticket.device_sn,
      created_at: rmaCase.ticket.created_at,
      ...rmaCase,
    };
    const changes = [
      ...Object.entries(ticket),
      ...Object.entries(caseData),
      ...(vendor ? [["vendor_name", vendor.name] as const] : []),
    ].filter(([k, v]) => {
      const old = before[k];
      const a = old instanceof Date ? old.getTime() : (old ?? null);
      const b = v instanceof Date ? v.getTime() : (v ?? null);
      return a !== b;
    });
    if (changes.length === 0) return { success: true as const, changed: 0 };

    const claimMoved = ticket.created_at !== undefined;
    await db.$transaction(async (tx) => {
      const res = await tx.rmaCase.updateMany({
        where: { id: rmaCase.id, direct_entry: true },
        data: {
          ...caseData,
          ...(vendor ? { vendor_id: vendorId, vendor_name: vendor.name } : {}),
          ...(claimMoved ? { created_at: ticket.created_at, handed_over_at: ticket.created_at } : {}),
        },
      });
      if (res.count === 0) throw new Error("not a direct claim");
      if (Object.keys(ticket).length > 0) await tx.ticket.update({ where: { id: rmaCase.ticket.id }, data: ticket });
      if (claimMoved) {
        // The claim's first status step moves with it.
        await tx.ticketStatusLog.updateMany({
          where: { ticket_id: rmaCase.ticket.id, old_status: null, new_status: "rma_process" },
          data: { created_at: ticket.created_at },
        });
      }
    });

    const show = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v === null || v === undefined || v === "" ? "kosong" : String(v));
    await logActivity(
      session,
      "rma.direct_claim_update",
      `${rmaCase.rma_code}: ${changes.map(([k, v]) => `${k} ${show(before[k])} → ${show(v)}`).join("; ")}.`,
      { type: "rma_case", id: rmaCase.id, label: rmaCase.rma_code },
    );

    revalidatePath(`/rma/cases/${rmaCase.id}`);
    revalidatePath("/rma/tickets");
    revalidatePath("/rma/dashboard");
    return { success: true as const, changed: changes.length };
  } catch (err) {
    unstable_rethrow(err);
    console.error("[RMA DIRECT CLAIM UPDATE ERROR]", err);
    return { error: "Gagal menyimpan data. Coba lagi." };
  }
}

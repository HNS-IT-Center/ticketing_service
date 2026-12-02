"use server";

import { unstable_rethrow } from "next/navigation";

import { revalidatePath, revalidateTag } from "next/cache";
import { db } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { uploadToR2, getExt, getFileType, deleteFromStorage } from "@/lib/r2";
import { storageFailedMessage } from "@/lib/upload-limit";
import { logActivity } from "@/lib/activity";
import { rmaStatusDisplay } from "@/lib/status-display";
import { getTicketPoints } from "@/lib/points";
import { cleanVendorName } from "@/lib/rma/vendor";
import { RMA_HOLD_REASONS, holdReasonAsksTechnician, isRmaHoldReason } from "@/lib/rma/hold-reason";
import {
  canActOnRma,
  offersStockInvoice,
  releasesTicket,
  ticketStatusAfterRma,
  stockInvoiceFileError,
  validateRmaTransition,
  type RmaTransitionInput,
} from "@/lib/rma/state-machine";
import { closingTimeLogEvent } from "@/lib/working-time";
import {
  OWNERSHIP_TEXT,
  SWITCHED_TO_STORE_NOTE,
  ownershipChangeNote,
  stockDataPending,
  validateOwnershipChange,
  validateStockData,
} from "@/lib/rma/ownership-change";
import { Prisma, type RmaStatus, type RmaDecision, type UnitOwnership, type RmaHoldReason } from "@prisma/client";
import { ADMIN_ROLES, isAdminRole } from "@/lib/admin-roles";
import { validateDeskNote } from "@/lib/rma/desk-note";

// ─── RMA code generator ────────────────────────────────────────────────────
// RMA-{STORECODE}-{YYMM}-{0001}, sequence restarting each month per store.

type TxClient = Parameters<Parameters<typeof db.$transaction>[0]>[0];

/** Matches the FileUpload limit used at intake. */
const MAX_DAMAGE_PHOTOS = 5;

function rmaCodePrefix(storeCode: string | null): string {
  const now = new Date();
  const yymm = `${String(now.getFullYear()).slice(2)}${String(now.getMonth() + 1).padStart(2, "0")}`;
  return `RMA-${storeCode ?? "HNS"}-${yymm}-`;
}

/**
 * Allocates the next code INSIDE a transaction.
 *
 * Reading the highest existing code is a lost-update race: two handovers at one
 * store in the same instant both read the same maximum and then fight over the
 * same number. Under PostgreSQL that was serialised by
 * `pg_advisory_xact_lock`, which has no MariaDB equivalent that behaves the
 * same way — `GET_LOCK()` is scoped to the connection rather than the
 * transaction, so it would need its own release path and its own tests.
 *
 * Dropped rather than translated, because the correctness of the result never
 * rested on it: the unique index on `rma_code` rejects a duplicate, and the
 * caller retries up to three times on exactly that violation. Without the lock
 * the retry fires more often; the code it finally allocates is the same one.
 *
 * If contention ever proves common — two staff at one store handing over within
 * milliseconds, repeatedly — GET_LOCK() can be added here without changing
 * anything around it.
 */
async function allocateRmaCode(tx: TxClient, prefix: string): Promise<string> {
  const last = await tx.rmaCase.findFirst({
    where: { rma_code: { startsWith: prefix } },
    orderBy: { rma_code: "desc" },
    select: { rma_code: true },
  });

  const lastSeq = last ? parseInt(last.rma_code.slice(prefix.length), 10) : 0;
  const next = Number.isNaN(lastSeq) ? 1 : lastSeq + 1;
  return `${prefix}${String(next).padStart(4, "0")}`;
}

/**
 * True when the error is a unique-constraint violation on rma_code specifically.
 *
 * Prisma reports the offending key differently depending on version and driver
 * — `meta.target` as a field array, `meta.constraint` as the index name, or only
 * in the message — so all three are inspected. A collision on ticket_id (a
 * second handover for the same ticket) must NOT match here: it is a real error
 * and retrying it would loop.
 */
function isRmaCodeCollision(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { code?: string; message?: string; meta?: Record<string, unknown> };

  const isUniqueViolation =
    e.code === "P2002" || (e.message ?? "").includes("Unique constraint failed");
  if (!isUniqueViolation) return false;

  const haystack = `${JSON.stringify(e.meta ?? {})} ${e.message ?? ""}`;
  return haystack.includes("rma_code");
}

// ─── Handover: technician → RMA desk ───────────────────────────────────────
/**
 * Moves a warranty_claim ticket from `on_progress` into `rma_process` and opens
 * its RmaCase, recording the service form the technician filled in.
 *
 * Only the technician assigned to the ticket, or an Administrator, may do this.
 */
export async function handoverToRmaAction(formData: FormData) {
  try {
    const session = await requireSession();

    const ticketId = formData.get("ticketId") as string;
    const unitOwnershipInput = formData.get("unit_ownership") as UnitOwnership | null;
    const stockOriginInput = ((formData.get("stock_origin") as string | null) || "").trim();
    const snVerified = formData.get("sn_verified") === "1";
    const physicalCondition = ((formData.get("physical_condition") as string | null) || "").trim();
    const faultDescription = ((formData.get("fault_description") as string | null) || "").trim();
    const testResult = ((formData.get("test_result") as string | null) || "").trim();
    // URL of an invoice already attached at intake; only upload when absent.
    const existingInvoiceUrl = ((formData.get("purchase_invoice_url") as string | null) || "").trim();
    const invoiceFiles = (formData.getAll("invoice_files") as File[]).filter((f) => f.size > 0);
    // Photographic evidence of the fault, separate from the invoice. The RMA
    // desk decides eligibility now, and it cannot do that on three lines of
    // typed description.
    const damageFiles = (formData.getAll("damage_files") as File[]).filter((f) => f.size > 0);
    const recommendedEligibleRaw = (formData.get("recommended_eligible") as string | null) || "";
    const recommendationNote =
      ((formData.get("recommendation_note") as string | null) || "").trim() || null;

    if (!ticketId) return { error: "Ticket not found" };

    const ticket = await db.ticket.findUnique({
      where: { id: ticketId },
      select: {
        id: true,
        ticket_code: true,
        ticket_type: true,
        device_type: true,
        status: true,
        technician_id: true,
        store_location: { select: { code: true } },
        rma_case: { select: { id: true } },
        warranty_detail: { select: { unit_ownership: true, stock_origin: true } },
        time_logs: { select: { event: true }, orderBy: { created_at: "asc" } },
        points_excluded_at: true,
      },
    });

    if (!ticket) return { error: "Ticket not found" };

    // Ownership recorded at intake is the answer; the handover does not get to
    // re-ask it. A claim opened before intake recorded it falls back to the
    // value the technician picks here, as it always did.
    const intakeOwnership = ticket.warranty_detail?.unit_ownership ?? null;
    const unitOwnership = intakeOwnership ?? unitOwnershipInput;
    const stockOrigin =
      intakeOwnership === "store_stock"
        ? stockOriginInput || ticket.warranty_detail?.stock_origin?.trim() || ""
        : stockOriginInput;

    // ── Authorization ──
    const isAdmin = isAdminRole(session.role);
    const isAssignedTechnician =
      session.role === "Technician" && ticket.technician_id === session.userId;
    if (!isAdmin && !isAssignedTechnician) {
      return { error: "Only the assigned technician or an Administrator can hand a unit to RMA." };
    }

    // ── Preconditions ──
    if (ticket.ticket_type !== "warranty_claim") {
      return { error: "Only warranty claim tickets can be handed over to RMA." };
    }
    if (ticket.status !== "on_progress") {
      return { error: `Ticket must be in progress to hand over to RMA (currently "${ticket.status}").` };
    }
    if (ticket.rma_case) {
      return { error: "This ticket already has an RMA case." };
    }

    // ── Service form validation ──
    if (unitOwnership !== "customer" && unitOwnership !== "store_stock") {
      return { error: "Unit ownership is required." };
    }
    if (!snVerified) {
      return { error: "Serial number must be verified before handing the unit to RMA." };
    }
    if (!physicalCondition) return { error: "Physical condition is required." };
    if (!faultDescription) return { error: "Fault description is required." };
    if (!testResult) return { error: "Test result is required." };

    if (damageFiles.length === 0) {
      return {
        error: "Minimal satu foto atau video kondisi/kerusakan unit wajib dilampirkan.",
      };
    }
    if (damageFiles.length > MAX_DAMAGE_PHOTOS) {
      return { error: `Maksimal ${MAX_DAMAGE_PHOTOS} berkas bukti kerusakan.` };
    }
    // Images AND video. This was images-only, on the reasoning that a video is
    // heavier and a scratch is harder to judge from one. Practice disagreed:
    // the desk kept holding cases for a video the technician had no way to
    // attach — "VIDEO KERUSAKAN BELUM DIKIRIMKAN" as a hold reason on a live
    // case. An intermittent fault is the normal reason a unit is claimed, and
    // it is exactly what a still cannot show.
    //
    // `FileType` already has `video`, and `components/ui/FilePreview.tsx`
    // already renders one, so the case page plays it without further change.
    // The ceiling is `serverActions.bodySizeLimit` in next.config.ts (20 MB for
    // the whole submission, not per file).
    const badFile = damageFiles.find(
      (f) => !f.type.startsWith("image/") && !f.type.startsWith("video/"),
    );
    if (badFile) {
      return {
        error: `Bukti kerusakan harus berupa gambar atau video. "${badFile.name}" bukan keduanya.`,
      };
    }

    if (recommendedEligibleRaw !== "yes" && recommendedEligibleRaw !== "no") {
      return { error: "Rekomendasi teknisi (layak / tidak layak) wajib dipilih." };
    }
    const recommendedEligible = recommendedEligibleRaw === "yes";

    // Optional when the technician thinks it qualifies — "looks covered" needs
    // no essay. Required when they think it does not: the desk is being told to
    // consider turning a customer down, and it should be told why.
    if (!recommendedEligible && !recommendationNote) {
      return {
        error: "Catatan wajib diisi bila rekomendasi teknisi adalah tidak layak.",
      };
    }
    if (unitOwnership === "store_stock" && !stockOrigin) {
      return { error: "Stock origin is required for a store stock unit." };
    }
    if (unitOwnership === "customer" && !existingInvoiceUrl && invoiceFiles.length === 0) {
      return { error: "A purchase invoice is required for a customer-owned unit." };
    }

    // ── The chosen invoice must be an attachment of THIS ticket ──
    // The URL arrives from the client, so it is never trusted on its own: an
    // arbitrary URL, or one belonging to another ticket, is rejected.
    if (existingInvoiceUrl) {
      const owned = await db.ticketAttachment.findFirst({
        where: { ticket_id: ticketId, file_url: existingInvoiceUrl },
        select: { id: true },
      });
      if (!owned) {
        return { error: "The selected invoice is not an attachment of this ticket." };
      }
    }

    // ── Upload the invoice only when intake did not already attach one ──
    let invoiceUrl: string | null = existingInvoiceUrl || null;
    if (!invoiceUrl && invoiceFiles.length > 0) {
      const file = invoiceFiles[0];
      const ext = getExt(file.type, file.name);
      const baseName = file.name
        .replace(/\.[^/.]+$/, "")
        .replace(/[^a-zA-Z0-9_-]/g, "-")
        .toLowerCase()
        .slice(0, 40);
      const path = `tickets/${ticketId}/rma-invoice_${ticket.ticket_code}_${baseName}.${ext}`;
      try {
        invoiceUrl = await uploadToR2(file, path);
      } catch (err) {
        console.error("[RMA INVOICE UPLOAD ERROR]", err);
        return { error: storageFailedMessage("nota pembelian") };
      }
      // Keep it visible in the ticket's normal attachment list too.
      await db.ticketAttachment.create({
        data: { ticket_id: ticketId, file_url: invoiceUrl, file_type: getFileType(file.type) },
      });
    }

    // ── Upload the damage photos ──
    // Before the case row exists, so a failed upload leaves nothing behind: the
    // handover simply has not happened yet.
    const damageUrls: { url: string; type: ReturnType<typeof getFileType> }[] = [];
    for (const [i, file] of damageFiles.entries()) {
      const ext = getExt(file.type, file.name);
      const path = `tickets/${ticketId}/rma-damage_${ticket.ticket_code}_${i + 1}.${ext}`;
      try {
        damageUrls.push({ url: await uploadToR2(file, path), type: getFileType(file.type) });
      } catch (err) {
        console.error("[RMA DAMAGE PHOTO UPLOAD ERROR]", err);
        return {
          error: storageFailedMessage("foto kerusakan"),
        };
      }
    }

    // Staff at the same store can hand over at the same instant and compute the
    // same next sequence, so a unique-violation on rma_code is retried with a
    // freshly generated code rather than surfaced to the technician.
    const rmaStaff = await db.user.findMany({
      where: { is_active: true, OR: [{ role: "RMA" }, { role: "Administrator" }, { role: "Owner" }] },
      select: { id: true },
    });

    let created: { id: string; rma_code: string } | null = null;
    let lastError: unknown = null;

    const codePrefix = rmaCodePrefix(ticket.store_location?.code ?? null);
    const claimPoints = getTicketPoints(ticket.ticket_type, ticket.device_type);

    // The budget is the concurrency this can absorb, not a round number.
    //
    // Each round, exactly one racer commits and the rest lose the unique index
    // on rma_code, so with N simultaneous handovers at one store the last one
    // needs its Nth attempt. Under PostgreSQL an advisory lock serialised them
    // and the retry was pure safety net; MariaDB has no transaction-scoped
    // equivalent, so the retry now carries the contention itself. At 3 — the
    // value inherited from the locked version — four parallel handovers made
    // the fourth fail, which is how the test caught it.
    //
    // Exhausting the budget is safe, only unhelpful: the unique index is what
    // guarantees codes never collide, so the caller gets "please try again"
    // rather than a duplicate. Ten is far above anything one store will ever do
    // in the same instant.
    //
    // The deterministic fix is a per-prefix counter row, whose InnoDB lock is
    // held to commit and released on rollback. That is a schema change and is
    // deliberately not bundled into the port — see BL19.
    const MAX_ALLOCATION_ATTEMPTS = 10;

    for (let attempt = 0; attempt < MAX_ALLOCATION_ATTEMPTS && created === null; attempt++) {
      try {
        created = await db.$transaction(async (tx) => {
          const rmaCode = await allocateRmaCode(tx, codePrefix);

          const rmaCase = await tx.rmaCase.create({
            data: {
              rma_code: rmaCode,
              ticket_id: ticketId,
              status: "pending_verification",
              unit_ownership: unitOwnership,
              stock_origin: unitOwnership === "store_stock" ? stockOrigin : null,
              purchase_invoice_url: invoiceUrl,
              sn_verified: snVerified,
              physical_condition: physicalCondition,
              fault_description: faultDescription,
              test_result: testResult,
              handed_over_by_id: session.userId,
              recommended_eligible: recommendedEligible,
              recommendation_note: recommendationNote,
            },
            select: { id: true, rma_code: true },
          });

          // Inside the transaction: a rolled-back handover leaves no orphaned
          // attachment rows pointing at the uploaded files.
          if (damageUrls.length > 0) {
            await tx.ticketAttachment.createMany({
              data: damageUrls.map((d) => ({
                ticket_id: ticketId,
                file_url: d.url,
                file_type: d.type,
              })),
            });
          }

          await tx.rmaEvent.create({
            data: {
              rma_case_id: rmaCase.id,
              from_status: null,
              to_status: "pending_verification",
              note: `Unit handed over to RMA (${rmaCode})`,
              actor_id: session.userId,
            },
          });

          await tx.ticket.update({
            where: { id: ticketId },
            data: { status: "rma_process", work_completed_at: new Date() },
          });

          await tx.ticketStatusLog.create({
            data: {
              ticket_id: ticketId,
              old_status: "on_progress",
              new_status: "rma_process",
              reason: `Handed over to RMA (${rmaCode})`,
              changed_by: session.userId,
            },
          });

          // The technician's part ends at handover; a running timer stops here.
          if (closingTimeLogEvent(ticket.time_logs, "rma_process")) {
            await tx.ticketTimeLog.create({
              data: { ticket_id: ticketId, event: "DONE", reason: `Otomatis: diserahkan ke RMA (${rmaCode})` },
            });
          }

          // The technician's work on a claim finishes here, so this is where
          // the claim is credited. The `done` written when the case closes --
          // possibly months later, by the RMA desk -- credits nothing; see
          // lib/kpi.ts. Inside the transaction, so a retried handover cannot
          // credit twice. Not for a ticket whose points were taken off.
          if (ticket.technician_id && !ticket.points_excluded_at) {
            await tx.technicianPerformance.upsert({
              where: { technician_id: ticket.technician_id },
              create: {
                technician_id: ticket.technician_id,
                tickets_handled: 1,
                success_count: 1,
                failed_count: 0,
                total_points_completed: claimPoints,
              },
              update: {
                tickets_handled: { increment: 1 },
                success_count: { increment: 1 },
                total_points_completed: { increment: claimPoints },
              },
            });
          }

          // Inside the transaction: if the handover rolls back, so do the alerts.
          if (rmaStaff.length > 0) {
            await tx.notification.createMany({
              data: rmaStaff.map((u) => ({
                user_id: u.id,
                ticket_id: ticketId,
                type: "rma_update" as const,
                message: `📦 Klaim baru menunggu verifikasi — ${rmaCode} (#${ticket.ticket_code})`,
              })),
            });
          }

          return rmaCase;
        });
      } catch (err) {
        if (isRmaCodeCollision(err)) {
          lastError = err;
          continue;
        }
        throw err;
      }
    }

    if (created === null) {
      console.error("[RMA CODE COLLISION] exhausted retries", lastError);
      return { error: "Failed to allocate an RMA number. Please try again." };
    }

    revalidatePath(`/technician/tickets/${ticketId}`);
    revalidatePath(`/admin/tickets/${ticketId}`);
    revalidatePath(`/sales/tickets/${ticketId}`);
    revalidatePath("/rma/dashboard");

    await logActivity(
      session,
      "rma.handover",
      `Menyerahkan klaim ${ticket.ticket_code} ke RMA sebagai ${created.rma_code}.`,
      { type: "ticket", id: ticketId, label: ticket.ticket_code },
    );

    // The handover is what puts the claim on the leaderboard, so the cached
    // scores are stale from this moment.
    revalidateTag("leaderboard-techs", "max");
    revalidateTag("leaderboard-stores", "max");
    revalidateTag("tech-month-winner", "max");
    if (ticket.technician_id) {
      revalidateTag(`user-profile:${ticket.technician_id}`, "max");
    }

    return { success: true, rmaCaseId: created.id, rmaCode: created.rma_code };
  } catch (err) {
    return unexpectedFailure(err, "HANDOVER TO RMA ERROR");
  }
}

// ─── The vendor a claim goes to ────────────────────────────────────────────
type ClaimVendor = { id: string; name: string; markClaims: boolean } | { id: null; name: string };

/**
 * Picked from the vendor list (`vendor_id`), or typed (`vendor_name`) when it
 * is not there yet. A typed name is matched to a vendor already on the list
 * the way the unique index compares names — case-insensitively, after
 * collapsing whitespace — so "ASUS SERVICE CENTER" lands on "Asus Service
 * Center" instead of becoming a second vendor. Nothing is written here: a new
 * vendor is created only once the transition has passed its checks.
 */
async function resolveClaimVendor(formData: FormData): Promise<{ error: string } | ClaimVendor | null> {
  const id = ((formData.get("vendor_id") as string | null) || "").trim();
  if (id) {
    const vendor = await db.vendor.findUnique({
      where: { id },
      select: { id: true, name: true, is_active: true, handles_claims: true },
    });
    if (!vendor || !vendor.is_active) return { error: "Vendor tidak ditemukan atau sudah nonaktif." };
    if (!vendor.handles_claims) {
      return {
        error: `${vendor.name} tidak ditandai menerima klaim garansi. Centang perannya di Daftar Vendor bila keliru.`,
      };
    }
    return { id: vendor.id, name: vendor.name, markClaims: false };
  }

  const typed = cleanVendorName((formData.get("vendor_name") as string | null) || "");
  if (!typed) return null;
  if (typed.length > 191) return { error: "Nama vendor terlalu panjang." };
  const existing = await db.vendor.findUnique({
    where: { name: typed },
    select: { id: true, name: true, is_active: true, handles_claims: true },
  });
  if (!existing) return { id: null, name: typed };
  if (!existing.is_active) {
    return {
      error: `Vendor "${existing.name}" sudah dinonaktifkan di Daftar Vendor. Aktifkan lagi di sana bila masih dipakai.`,
    };
  }
  // The desk is saying this vendor takes claims; the list learns it.
  return { id: existing.id, name: existing.name, markClaims: !existing.handles_claims };
}

/** Writes what resolveClaimVendor decided, and returns the vendor's id. */
async function claimVendorId(vendor: ClaimVendor): Promise<string> {
  if (vendor.id !== null) {
    if (vendor.markClaims) {
      await db.vendor.update({ where: { id: vendor.id }, data: { handles_claims: true } });
    }
    return vendor.id;
  }
  try {
    const created = await db.vendor.create({
      data: { name: vendor.name, handles_claims: true },
      select: { id: true },
    });
    return created.id;
  } catch (err) {
    // Someone added the same name a moment ago: use theirs.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const again = await db.vendor.findUnique({ where: { name: vendor.name }, select: { id: true } });
      if (again) return again.id;
    }
    throw err;
  }
}

// ─── Transition an existing RMA case ───────────────────────────────────────
/**
 * The single entry point for every RMA state change. Rules live in
 * lib/rma/state-machine.ts; this function only enforces them against the DB.
 *
 * Concurrency: the update is guarded by the status the caller believed the case
 * was in, so two staff acting at once produce exactly one winner.
 */
export async function transitionRmaAction(formData: FormData) {
  try {
    const session = await requireSession();

    const rmaCaseId = formData.get("rmaCaseId") as string;
    const toStatus = formData.get("toStatus") as RmaStatus | null;

    if (!canActOnRma(session.role)) {
      return { error: "Hanya tim RMA dan Administrator yang dapat mengubah status klaim." };
    }
    if (!rmaCaseId || !toStatus) return { error: "RMA case not found" };

    // Only the move to the vendor records one, so only that move reads it.
    const claimVendor = toStatus === "submitted_to_vendor" ? await resolveClaimVendor(formData) : null;
    if (claimVendor && "error" in claimVendor) return { error: claimVendor.error };
    const vendorName = claimVendor?.name ?? null;

    const rawHoldCode = ((formData.get("hold_reason_code") as string | null) || "").trim();
    if (rawHoldCode && !isRmaHoldReason(rawHoldCode)) {
      return { error: "Kategori alasan ditahan tidak dikenal." };
    }
    const holdReasonCode = rawHoldCode ? (rawHoldCode as RmaHoldReason) : null;

    const input: RmaTransitionInput = {
      hold_reason_code: holdReasonCode,
      hold_reason: ((formData.get("hold_reason") as string | null) || "").trim() || null,
      ineligibility_reason:
        ((formData.get("ineligibility_reason") as string | null) || "").trim() || null,
      stock_transfer_number:
        ((formData.get("stock_transfer_number") as string | null) || "").trim() || null,
      customer_ticket_number:
        ((formData.get("customer_ticket_number") as string | null) || "").trim() || null,
      vendor_name: vendorName,
      vendor_rma_number: ((formData.get("vendor_rma_number") as string | null) || "").trim() || null,
      shipping_tracking: ((formData.get("shipping_tracking") as string | null) || "").trim() || null,
      decision: ((formData.get("decision") as string | null) || "").trim() as RmaDecision | null,
      decision_notes: ((formData.get("decision_notes") as string | null) || "").trim() || null,
      replacement_sn: ((formData.get("replacement_sn") as string | null) || "").trim() || null,
      note: ((formData.get("note") as string | null) || "").trim() || null,
    };

    const rmaCase = await db.rmaCase.findUnique({
      where: { id: rmaCaseId },
      select: {
        id: true,
        rma_code: true,
        status: true,
        ticket_id: true,
        unit_ownership: true,
        stock_transfer_number: true,
        purchase_invoice_url: true,
        ticket: {
          select: { id: true, ticket_code: true, status: true, technician_id: true },
        },
        // A case RMA switched to store stock: its transfer number is filled
        // from the case page later, and the desk does not wait for it.
        _count: { select: { events: { where: { note: { startsWith: SWITCHED_TO_STORE_NOTE } } } } },
      },
    });

    if (!rmaCase) return { error: "RMA case not found" };

    const fromStatus = rmaCase.status;

    const check = validateRmaTransition({
      role: session.role,
      from: fromStatus,
      to: toStatus,
      input,
      unitOwnership: rmaCase.unit_ownership,
      recordedStockTransferNumber: rmaCase.stock_transfer_number,
      stockDataFilledLater: rmaCase.unit_ownership === "store_stock" && rmaCase._count.events > 0,
    });
    if (!check.ok) return { error: check.error };

    // Turning a claim down is the one desk decision the customer sees, so it
    // carries the same evidence burden the technician now carries at handover.
    const ineligibleFiles = (formData.getAll("damage_files") as File[]).filter(
      (f) => f.size > 0
    );
    if (toStatus === "ineligible") {
      if (ineligibleFiles.length === 0) {
        return { error: "Minimal satu foto bukti wajib dilampirkan saat menolak klaim." };
      }
      if (ineligibleFiles.length > MAX_DAMAGE_PHOTOS) {
        return { error: `Maksimal ${MAX_DAMAGE_PHOTOS} foto.` };
      }
      const bad = ineligibleFiles.find((f) => !f.type.startsWith("image/"));
      if (bad) return { error: `Foto harus berupa gambar. "${bad.name}" bukan gambar.` };
    }

    // Proof of handover for a customer's own unit. Optional by decision — the
    // receipt is not always in hand when the unit is sent — but when photos are
    // supplied they carry the same burden as every other evidence upload here.
    const receiptFiles = (formData.getAll("receipt_files") as File[]).filter(
      (f) => f.size > 0
    );
    if (receiptFiles.length > 0) {
      if (toStatus !== "submitted_to_vendor") {
        return { error: "Foto tanda terima hanya dilampirkan saat mengajukan ke vendor." };
      }
      if (receiptFiles.length > MAX_DAMAGE_PHOTOS) {
        return { error: `Maksimal ${MAX_DAMAGE_PHOTOS} foto tanda terima.` };
      }
      const badReceipt = receiptFiles.find((f) => !f.type.startsWith("image/"));
      if (badReceipt) {
        return { error: `Foto harus berupa gambar. "${badReceipt.name}" bukan gambar.` };
      }
    }

    // A store-stock unit's supplier invoice, optional (owner, 2026-11-18).
    // When one is sent it is checked before anything is written.
    const invoiceOffered = offersStockInvoice({
      unitOwnership: rmaCase.unit_ownership,
      to: toStatus,
      recordedInvoiceUrl: rmaCase.purchase_invoice_url,
    });
    const stockInvoiceFiles = (formData.getAll("stock_invoice_files") as File[]).filter((f) => f.size > 0);
    if (invoiceOffered) {
      const invoiceError = stockInvoiceFileError(stockInvoiceFiles);
      if (invoiceError) return { error: invoiceError };
    }

    // ── Fields this transition writes onto the case ──
    const now = new Date();
    const data: Record<string, unknown> = { status: toStatus, handler_id: session.userId };

    // Uploaded before the status moves, because the move depends on it: a
    // failed upload leaves the case where it was.
    let stockInvoiceUrl: string | null = null;
    if (invoiceOffered && stockInvoiceFiles.length > 0) {
      const file = stockInvoiceFiles[0];
      try {
        stockInvoiceUrl = await uploadToR2(
          file,
          `tickets/${rmaCase.ticket_id}/rma-invoice_${rmaCase.rma_code}.${getExt(file.type, file.name)}`,
        );
      } catch (err) {
        console.error("[RMA STOCK INVOICE UPLOAD ERROR]", err);
        return { error: storageFailedMessage("nota pembelian") };
      }
      data.purchase_invoice_url = stockInvoiceUrl;
    }

    if (toStatus === "on_hold") {
      data.hold_reason = input.hold_reason;
      data.hold_reason_code = holdReasonCode;
    }
    // Leaving on_hold clears the reason so a stale one cannot linger in the UI.
    if (fromStatus === "on_hold" && toStatus !== "on_hold") {
      data.hold_reason = null;
      data.hold_reason_code = null;
    }

    // Written on whichever transition demanded it, so the number lands with the
    // move that required it rather than waiting for a later step.
    if (input.stock_transfer_number) {
      data.stock_transfer_number = input.stock_transfer_number;
    }

    if (toStatus === "submitted_to_vendor") {
      // validateRmaTransition has required the vendor by now.
      if (claimVendor) data.vendor_id = await claimVendorId(claimVendor);
      data.vendor_name = input.vendor_name;
      data.vendor_rma_number = input.vendor_rma_number;
      data.customer_ticket_number = input.customer_ticket_number;
      data.shipping_tracking = input.shipping_tracking;
      data.submitted_at = now;
    }
    if (toStatus === "in_vendor_process" && input.shipping_tracking) {
      data.shipping_tracking = input.shipping_tracking;
    }
    // A customer's unit is often given its reference only once the vendor has
    // it; filled in here, or with the decision when "Vendor Memproses" was
    // skipped, when it was not known at submission.
    if ((toStatus === "in_vendor_process" || toStatus === "vendor_decided") && input.customer_ticket_number) {
      data.customer_ticket_number = input.customer_ticket_number;
    }
    if (toStatus === "vendor_decided") {
      data.decision = input.decision;
      data.decision_notes = input.decision_notes;
      data.replacement_sn = input.decision === "replaced" ? input.replacement_sn : null;
      data.decided_at = now;
    }
    // "Unit Diterima & Tutup Case" closes straight from the decision, so the
    // receipt is stamped with it; a case already at unit_received has its own.
    if (toStatus === "unit_received" || (toStatus === "closed" && fromStatus === "vendor_decided")) {
      data.unit_received_at = now;
    }
    if (toStatus === "ineligible") data.closed_at = now;
    if (toStatus === "closed") data.closed_at = now;
    if (toStatus === "cancelled") {
      data.hold_reason = input.hold_reason;
      data.closed_at = now;
    }

    // ── Optimistic lock: only apply if nobody changed the status meanwhile ──
    const updated = await db.rmaCase.updateMany({
      where: { id: rmaCaseId, status: fromStatus },
      data,
    });
    if (updated.count === 0) {
      // Someone else moved the case: the invoice uploaded for this attempt belongs to nothing.
      if (stockInvoiceUrl) await deleteFromStorage(stockInvoiceUrl).catch(() => false);
      return { error: "Status sudah diubah user lain. Muat ulang halaman untuk melihat kondisi terbaru." };
    }
    if (stockInvoiceUrl) {
      await db.ticketAttachment.create({
        data: {
          ticket_id: rmaCase.ticket_id,
          file_url: stockInvoiceUrl,
          file_type: getFileType(stockInvoiceFiles[0].type),
          kind: "invoice",
        },
      });
    }

    await db.rmaEvent.create({
      data: {
        rma_case_id: rmaCaseId,
        from_status: fromStatus,
        to_status: toStatus,
        note:
          input.note ||
          input.ineligibility_reason ||
          input.hold_reason ||
          input.decision_notes ||
          null,
        actor_id: session.userId,
      },
    });

    // Handover proof for a customer's unit. Uploaded after the status change has
    // committed, and a failure is logged rather than surfaced: losing a photo
    // must not undo a transition that already happened, exactly as on the
    // ineligible path below.
    if (toStatus === "submitted_to_vendor" && receiptFiles.length > 0) {
      for (const [i, file] of receiptFiles.entries()) {
        const ext = getExt(file.type, file.name);
        const path = `tickets/${rmaCase.ticket_id}/rma-receipt_${rmaCase.rma_code}_${i + 1}.${ext}`;
        try {
          const url = await uploadToR2(file, path);
          await db.ticketAttachment.create({
            data: {
              ticket_id: rmaCase.ticket_id,
              file_url: url,
              file_type: getFileType(file.type),
            },
          });
        } catch (err) {
          console.error("[RMA RECEIPT PHOTO UPLOAD ERROR]", err);
        }
      }
    }

    // ── The desk found the claim outside warranty cover ──
    // Written after the optimistic lock succeeded, so a losing concurrent
    // caller cannot mark the ticket ineligible. upsert because a warranty
    // ticket created before the detail row existed may not have one.
    if (toStatus === "ineligible") {
      for (const [i, file] of ineligibleFiles.entries()) {
        const ext = getExt(file.type, file.name);
        const path = `tickets/${rmaCase.ticket_id}/rma-ineligible_${rmaCase.rma_code}_${i + 1}.${ext}`;
        try {
          const url = await uploadToR2(file, path);
          await db.ticketAttachment.create({
            data: {
              ticket_id: rmaCase.ticket_id,
              file_url: url,
              file_type: getFileType(file.type),
            },
          });
        } catch (err) {
          // The status change already committed; losing a photo must not undo
          // it, so this is logged rather than surfaced as a failed transition.
          console.error("[RMA INELIGIBLE PHOTO UPLOAD ERROR]", err);
        }
      }

      await db.ticketWarrantyDetail.upsert({
        where: { ticket_id: rmaCase.ticket_id },
        create: {
          ticket_id: rmaCase.ticket_id,
          purchase_date: new Date(),
          claim_eligible: false,
          ineligibility_reason: input.ineligibility_reason,
        },
        update: {
          claim_eligible: false,
          ineligibility_reason: input.ineligibility_reason,
        },
      });
    }

    // ── Closing or cancelling hands the ticket back ──
    // A customer's unit returns to the handover chain at `done`; store stock
    // ends here, at `completed` (ticketStatusAfterRma).
    if (releasesTicket(toStatus) && rmaCase.ticket.status === "rma_process") {
      const ticketStatus = ticketStatusAfterRma(rmaCase.unit_ownership);
      await db.$transaction([
        db.ticket.update({ where: { id: rmaCase.ticket_id }, data: { status: ticketStatus } }),
        db.ticketStatusLog.create({
          data: {
            ticket_id: rmaCase.ticket_id,
            old_status: "rma_process",
            new_status: ticketStatus,
            reason:
              toStatus === "closed"
                ? `RMA case ${rmaCase.rma_code} closed`
                : toStatus === "ineligible"
                  ? `RMA case ${rmaCase.rma_code} — klaim tidak layak`
                  : `RMA case ${rmaCase.rma_code} cancelled`,
            changed_by: session.userId,
          },
        }),
      ]);
    }

    // ── Tell the people who can act on this ──
    //
    // A hold used to notify the technician with "verified → on_hold", which
    // names no action. When the desk is waiting on something only the
    // technician has, the message asks for that thing by name and their ticket
    // page grows a panel to send it. "Lainnya" has no automatic remedy, so an
    // administrator is told instead.
    const askedFor =
      toStatus === "on_hold" && holdReasonCode
        ? RMA_HOLD_REASONS[holdReasonCode].asksTechnicianFor
        : null;

    if (rmaCase.ticket.technician_id && rmaCase.ticket.technician_id !== session.userId) {
      await db.notification.create({
        data: {
          user_id: rmaCase.ticket.technician_id,
          ticket_id: rmaCase.ticket_id,
          type: "rma_update",
          message: askedFor
            ? `📎 ${rmaCase.rma_code} (#${rmaCase.ticket.ticket_code}): tim RMA meminta ${askedFor}.`
            : `🔧 ${rmaCase.rma_code} (#${rmaCase.ticket.ticket_code}): ${fromStatus} → ${toStatus}`,
        },
      });
    }

    if (toStatus === "on_hold" && holdReasonCode === "other") {
      const admins = await db.user.findMany({
        where: { role: { in: [...ADMIN_ROLES] }, is_active: true },
        select: { id: true },
      });
      if (admins.length > 0) {
        await db.notification.createMany({
          data: admins.map((a) => ({
            user_id: a.id,
            ticket_id: rmaCase.ticket_id,
            type: "rma_update" as const,
            message: `⏸️ ${rmaCase.rma_code} (#${rmaCase.ticket.ticket_code}) ditahan: ${input.hold_reason ?? "tanpa keterangan"}`,
          })),
        });
      }
    }

    const extra = [
      vendorName && `vendor ${vendorName}`,
      holdReasonCode && `alasan: ${RMA_HOLD_REASONS[holdReasonCode].label}${input.hold_reason ? ` — ${input.hold_reason}` : ""}`,
      input.ineligibility_reason && `alasan: ${input.ineligibility_reason}`,
    ].filter(Boolean);
    await logActivity(
      session,
      "rma.transition",
      `${rmaCase.rma_code} (${rmaCase.ticket.ticket_code}): ${rmaStatusDisplay(fromStatus).label} → ${rmaStatusDisplay(toStatus).label}${
        extra.length ? ` (${extra.join("; ")})` : ""
      }.`,
      { type: "rma_case", id: rmaCaseId, label: rmaCase.rma_code },
    );

    revalidatePath(`/rma/cases/${rmaCaseId}`);
    revalidatePath("/rma/dashboard");
    revalidatePath(`/technician/tickets/${rmaCase.ticket_id}`);
    revalidatePath(`/admin/tickets/${rmaCase.ticket_id}`);
    revalidatePath(`/sales/tickets/${rmaCase.ticket_id}`);

    return { success: true, status: toStatus };
  } catch (err) {
    return unexpectedFailure(err, "RMA TRANSITION ERROR");
  }
}

/**
 * The technician sends back whatever the desk asked for while holding the case.
 *
 * Only reachable while the case is `on_hold` with a reason that names something
 * the technician can supply. The desk is notified when it lands, but the case
 * is NOT moved: whether the evidence is good enough is the desk's call, and
 * auto-releasing a hold would take that decision away from them.
 */
/**
 * What an unexpected failure says to the person in front of it.
 *
 * Both actions used to return `err.message` straight through, so a Prisma
 * failure reached a technician's screen as "Invalid
 * `prisma.rmaCase.updateMany()` invocation: The column `hold_reason_code` does
 * not exist in the current database." That names internal tables and columns,
 * and tells the reader nothing they can act on. The detail still goes to the
 * server log, which is where it is useful.
 *
 * Every message a user is meant to act on is returned explicitly above; this
 * only covers the ones nobody planned for.
 */
function unexpectedFailure(err: unknown, context: string): { error: string } {
  // A redirect (session over) or notFound is Next's to handle, not a failure.
  unstable_rethrow(err);
  console.error(`[${context}]`, err);
  return {
    error:
      "Terjadi kesalahan di server dan perubahan tidak tersimpan. Coba lagi; " +
      "bila tetap gagal, hubungi administrator.",
  };
}

export async function submitHoldEvidenceAction(formData: FormData) {
  try {
    const session = await requireSession();
    const ticketId = formData.get("ticket_id") as string;
    if (!ticketId) return { error: "Ticket tidak ditemukan." };

    const files = (formData.getAll("evidence_files") as File[]).filter((f) => f && f.size > 0);

    const rmaCase = await db.rmaCase.findUnique({
      where: { ticket_id: ticketId },
      select: {
        id: true,
        rma_code: true,
        status: true,
        hold_reason_code: true,
        handler_id: true,
        handed_over_by_id: true,
        ticket: { select: { id: true, ticket_code: true, technician_id: true } },
      },
    });
    if (!rmaCase) return { error: "Klaim ini belum diserahkan ke RMA." };

    // Whoever examined the unit is who can photograph it again. The assigned
    // technician counts too, because a ticket can change hands.
    const mayAnswer =
      isAdminRole(session.role) ||
      session.userId === rmaCase.handed_over_by_id ||
      session.userId === rmaCase.ticket.technician_id;
    if (!mayAnswer) {
      return { error: "Hanya teknisi yang menangani tiket ini yang dapat mengirim bukti." };
    }

    if (rmaCase.status !== "on_hold") {
      return { error: "Klaim ini sedang tidak ditahan, jadi tidak ada yang diminta." };
    }
    const code = rmaCase.hold_reason_code;
    if (!code || !holdReasonAsksTechnician(code)) {
      return { error: "Tidak ada bukti yang diminta untuk klaim ini." };
    }

    if (files.length === 0) {
      return { error: `Minimal satu berkas wajib dilampirkan: ${RMA_HOLD_REASONS[code].asksTechnicianFor}.` };
    }
    if (files.length > MAX_DAMAGE_PHOTOS) {
      return { error: `Maksimal ${MAX_DAMAGE_PHOTOS} berkas.` };
    }

    // Each reason asks for a particular kind of thing; sending a photo when the
    // desk asked for a video leaves the case held for exactly the same reason.
    const allowed: Record<typeof code, (mime: string) => boolean> = {
      missing_damage_video: (m) => m.startsWith("video/"),
      missing_damage_photo: (m) => m.startsWith("image/"),
      missing_purchase_invoice: (m) => m.startsWith("image/") || m === "application/pdf",
    } as Record<typeof code, (mime: string) => boolean>;
    const accepts = allowed[code];
    const bad = files.find((f) => !accepts(f.type));
    if (bad) {
      return {
        error: `Berkas harus berupa ${RMA_HOLD_REASONS[code].asksTechnicianFor}. "${bad.name}" tidak sesuai.`,
      };
    }

    const uploaded: string[] = [];
    for (const [i, file] of files.entries()) {
      const ext = getExt(file.type, file.name);
      const path = `tickets/${ticketId}/rma-hold-evidence_${rmaCase.rma_code}_${Date.now()}_${i + 1}.${ext}`;
      try {
        const url = await uploadToR2(file, path);
        await db.ticketAttachment.create({
          data: { ticket_id: ticketId, file_url: url, file_type: getFileType(file.type) },
        });
        uploaded.push(url);
      } catch (err) {
        console.error("[RMA HOLD EVIDENCE UPLOAD ERROR]", err);
        return { error: storageFailedMessage("berkas") };
      }
    }

    // The case stays on_hold. This is the trail showing the request was answered.
    await db.rmaEvent.create({
      data: {
        rma_case_id: rmaCase.id,
        from_status: "on_hold",
        to_status: "on_hold",
        actor_id: session.userId,
        note: `Teknisi mengirim ${uploaded.length} berkas: ${RMA_HOLD_REASONS[code].asksTechnicianFor}`,
      },
    });

    // Tell the desk. Without this the request is answered into silence and the
    // case keeps ageing on the dashboard.
    const desk = await db.user.findMany({
      where: {
        is_active: true,
        OR: [{ role: "RMA" }, ...(rmaCase.handler_id ? [{ id: rmaCase.handler_id }] : [])],
      },
      select: { id: true },
    });
    if (desk.length > 0) {
      await db.notification.createMany({
        data: desk.map((u) => ({
          user_id: u.id,
          ticket_id: ticketId,
          type: "rma_update" as const,
          message: `📎 ${rmaCase.rma_code} (#${rmaCase.ticket.ticket_code}): teknisi mengirim ${RMA_HOLD_REASONS[code].asksTechnicianFor}.`,
        })),
      });
    }

    await logActivity(
      session,
      "rma.hold_evidence",
      `Mengirim ${uploaded.length} berkas ${RMA_HOLD_REASONS[code].asksTechnicianFor} untuk ${rmaCase.rma_code}.`,
      { type: "rma_case", id: rmaCase.id, label: rmaCase.rma_code },
    );

    revalidatePath(`/technician/tickets/${ticketId}`);
    revalidatePath(`/admin/tickets/${ticketId}`);
    revalidatePath(`/rma/cases/${rmaCase.id}`);
    revalidatePath("/rma/dashboard");

    return { success: true, count: uploaded.length };
  } catch (err) {
    unstable_rethrow(err);
    console.error("[RMA HOLD EVIDENCE ERROR]", err);
    return { error: "Gagal mengirim bukti. Coba lagi." };
  }
}

// ─── Ownership: Klaim User ⇄ Klaim Toko ─────────────────────────────────────
/**
 * The RMA desk changes whose unit a claim is for, directly (owner,
 * 2026-11-25) — usually a customer's claim the shop takes over by swapping in
 * a unit from stock once the distributor agreed to replace it. No approval:
 * the store's kepala toko is told. Rules in lib/rma/ownership-change.ts.
 *
 * A switch clears the stock data either way — it is filled again from the
 * case page for store stock, a customer's unit has none — and the note keeps
 * what was cleared.
 * Conditional on the ownership and status read, so two people changing it at
 * once record one change.
 */
export async function changeRmaOwnershipAction(formData: FormData) {
  try {
    const session = await requireSession();
    const rmaCaseId = formData.get("rma_case_id") as string;
    if (!rmaCaseId) return { error: "Case tidak ditemukan." };

    const rmaCase = await db.rmaCase.findUnique({
      where: { id: rmaCaseId },
      select: {
        id: true,
        rma_code: true,
        status: true,
        unit_ownership: true,
        stock_origin: true,
        stock_transfer_number: true,
        ticket_id: true,
        ticket: { select: { ticket_code: true, store_location_id: true } },
      },
    });
    if (!rmaCase) return { error: "Case tidak ditemukan." };

    const check = validateOwnershipChange({
      role: session.role,
      status: rmaCase.status,
      current: rmaCase.unit_ownership,
      next: formData.get("unit_ownership") as string | null,
      reason: formData.get("reason") as string | null,
    });
    if (!check.ok) return { error: check.error };

    const note = ownershipChangeNote(rmaCase.unit_ownership, check.next, check.reason, rmaCase);
    const changed = await db.$transaction(async (tx) => {
      const res = await tx.rmaCase.updateMany({
        where: { id: rmaCase.id, unit_ownership: rmaCase.unit_ownership, status: rmaCase.status },
        data: { unit_ownership: check.next, stock_origin: null, stock_transfer_number: null },
      });
      if (res.count === 0) return false;
      // The case keeps its stage; the event is the trail — and, for a switch to
      // store stock, the record that its stock data is filled from the case page.
      await tx.rmaEvent.create({
        data: { rma_case_id: rmaCase.id, from_status: rmaCase.status, to_status: rmaCase.status, actor_id: session.userId, note },
      });
      return true;
    });
    if (!changed) return { error: "Case baru saja diubah orang lain. Muat ulang halaman lalu coba lagi." };

    const label = `${rmaCase.rma_code} (#${rmaCase.ticket.ticket_code})`;
    const storeId = rmaCase.ticket.store_location_id;
    const supervisors = storeId
      ? await db.storeSupervisorAssignment.findMany({ where: { store_id: storeId, user: { is_active: true } }, select: { user_id: true } })
      : [];
    // "Sepengetahuan kepala toko": told, nothing waits on them.
    const notices = supervisors.map((s) => ({
      user_id: s.user_id,
      message: `🔁 ${label} diubah ke ${OWNERSHIP_TEXT[check.next]} oleh ${session.name}. Alasan: ${check.reason}`,
    }));
    if (notices.length > 0) {
      await db.notification.createMany({
        data: notices.map((n) => ({ ...n, ticket_id: rmaCase.ticket_id, type: "rma_update" as const })),
      });
    }

    await logActivity(session, "rma.ownership", note, { type: "rma_case", id: rmaCase.id, label: rmaCase.rma_code });

    revalidatePath(`/rma/cases/${rmaCase.id}`);
    revalidatePath("/rma/tickets");
    revalidatePath("/rma/dashboard");
    revalidatePath("/rma/analisa");
    revalidatePath(`/admin/tickets/${rmaCase.ticket_id}`);
    revalidatePath(`/technician/tickets/${rmaCase.ticket_id}`);

    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    console.error("[RMA OWNERSHIP ERROR]", err);
    return { error: "Gagal mengubah kepemilikan. Coba lagi." };
  }
}

/**
 * RMA — or Admin / Owner — fills or corrects the stock data of a claim
 * switched to store stock: Asal stok and Nomor Pemindahan Stok (owner,
 * 2026-11-25), from the case page. Only such a case; a claim opened as store
 * stock keeps its own path.
 */
export async function fillClaimStockDataAction(formData: FormData) {
  try {
    const session = await requireSession();
    const rmaCaseId = formData.get("rma_case_id") as string;
    if (!rmaCaseId) return { error: "Case tidak ditemukan." };

    const rmaCase = await db.rmaCase.findUnique({
      where: { id: rmaCaseId },
      select: {
        id: true,
        rma_code: true,
        unit_ownership: true,
        stock_origin: true,
        stock_transfer_number: true,
        _count: { select: { events: { where: { note: { startsWith: SWITCHED_TO_STORE_NOTE } } } } },
      },
    });
    if (!rmaCase) return { error: "Case tidak ditemukan." };

    const check = validateStockData({
      role: session.role,
      switched: rmaCase.unit_ownership === "store_stock" && rmaCase._count.events > 0,
      stockOrigin: formData.get("stock_origin") as string | null,
      transferNumber: formData.get("stock_transfer_number") as string | null,
    });
    if (!check.ok) return { error: check.error };

    const corrected = !stockDataPending(rmaCase);
    const note = `${corrected ? "Data stok dikoreksi" : "Data stok diisi"}: asal stok ${check.stockOrigin}, nomor pemindahan ${check.transferNumber}`;
    const saved = await db.$transaction(async (tx) => {
      const res = await tx.rmaCase.updateMany({
        where: { id: rmaCase.id, unit_ownership: "store_stock" },
        data: { stock_origin: check.stockOrigin, stock_transfer_number: check.transferNumber },
      });
      if (res.count === 0) return false;
      const current = await tx.rmaCase.findUniqueOrThrow({ where: { id: rmaCase.id }, select: { status: true } });
      await tx.rmaEvent.create({
        data: { rma_case_id: rmaCase.id, from_status: current.status, to_status: current.status, actor_id: session.userId, note },
      });
      return true;
    });
    if (!saved) return { error: "Case ini sudah bukan Klaim Toko. Muat ulang halaman." };

    await logActivity(session, "rma.stock_data", note, { type: "rma_case", id: rmaCase.id, label: rmaCase.rma_code });

    revalidatePath(`/rma/cases/${rmaCase.id}`);
    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    console.error("[RMA STOCK DATA ERROR]", err);
    return { error: "Gagal menyimpan data stok. Coba lagi." };
  }
}

/**
 * "Keterangan" on an RMA case, saved at any time and any stage (owner,
 * 2026-12-02). Not a stage change, so no RmaEvent; Log Aktivitas keeps the
 * previous text, so an overwritten note can still be read back.
 */
export async function updateRmaDeskNoteAction(formData: FormData) {
  try {
    const session = await requireSession();
    const rmaCaseId = formData.get("rma_case_id");
    if (typeof rmaCaseId !== "string" || !rmaCaseId) return { error: "Case tidak ditemukan." };

    const check = validateDeskNote(session.role, formData.get("desk_note"));
    if (!check.ok) return { error: check.error };

    const rmaCase = await db.rmaCase.findUnique({
      where: { id: rmaCaseId },
      select: { id: true, rma_code: true, desk_note: true },
    });
    if (!rmaCase) return { error: "Case tidak ditemukan." };
    if ((rmaCase.desk_note ?? null) === check.note) return { success: true };

    await db.rmaCase.update({
      where: { id: rmaCase.id },
      data: {
        desk_note: check.note,
        desk_note_at: check.note ? new Date() : null,
        desk_note_by_name: check.note ? session.name : null,
      },
    });

    const summary = check.note
      ? `Keterangan: ${check.note}${rmaCase.desk_note ? ` (sebelumnya: ${rmaCase.desk_note})` : ""}`
      : `Keterangan dihapus (sebelumnya: ${rmaCase.desk_note})`;
    await logActivity(session, "rma.note", summary, { type: "rma_case", id: rmaCase.id, label: rmaCase.rma_code });

    revalidatePath(`/rma/cases/${rmaCase.id}`);
    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    console.error("[RMA DESK NOTE ERROR]", err);
    return { error: "Gagal menyimpan keterangan. Coba lagi." };
  }
}

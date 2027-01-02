"use server";

import { unstable_rethrow } from "next/navigation";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/session";
import { uploadToR2, getExt, getFileType } from "@/lib/r2";
import { logActivity } from "@/lib/activity";
import { isBuildTicket } from "@/lib/pc-build-quote/build-ticket";
import { checkFirstMessage, notSavedMessage } from "@/lib/action-failure";
import { storageFailedMessage } from "@/lib/upload-limit";

/** Sanitize a filename: strip extension, replace unsafe chars with dash */
function sanitizeName(name: string): string {
  const withoutExt = name.replace(/\.[^/.]+$/, "");
  return withoutExt.replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase().slice(0, 40);
}

// ─── Upload First Build ────────────────────────────────────────────────────
// Called from PcBuildHandover. First Build is the components laid out BEFORE
// assembly, required before work starts (lib/pc-build-quote/build-ticket) —
// the finished build is the photo sent with "Mark Done".
export async function uploadFirstBuildAction(formData: FormData) {
  const session = await requireRole("Sales", "Administrator", "Technician");
  const ticketId = formData.get("ticketId") as string;
  const file = formData.get("file") as File;

  if (!ticketId) return { error: "Ticket ID is required" };
  if (!file || file.size === 0) return { error: "No file was uploaded" };

  const ticket = await db.ticket.findUnique({
    where: { id: ticketId },
    select: {
      id: true, ticket_code: true, ticket_type: true, device_type: true,
      status: true, technician_id: true, sales_id: true,
      pc_build_detail: true,
    },
  });
  if (!ticket) return { error: "Ticket not found" };
  if (!isBuildTicket(ticket.ticket_type, ticket.device_type)) {
    return { error: "Foto First Build hanya untuk tiket Rakit PC dan Upgrade Rakitan PC." };
  }

  if (session.role === "Sales" && ticket.sales_id !== session.userId)
    return { error: "Unauthorized. You are not assigned to this ticket" };
  if (session.role === "Technician" && ticket.technician_id !== session.userId)
    return { error: "Unauthorized. You are not assigned to this ticket" };

  try {
    const ext = getExt(file.type, file.name);
    const baseName = sanitizeName(file.name);
    // e.g. first-build_HNS-NGW-001_layout.webp
    const fileName = `first-build_${ticket.ticket_code}_${baseName}.${ext}`;
    const path = `tickets/${ticketId}/${fileName}`;

    let publicUrl: string;
    try {
      publicUrl = await uploadToR2(file, path);
    } catch (err) {
      console.error("[UPLOAD ERROR]", err);
      return { error: storageFailedMessage("foto rakitan") };
    }
    const fileType = getFileType(file.type);

    await Promise.all([
      // Keep in attachments for history
      db.ticketAttachment.create({
        data: { ticket_id: ticketId, file_url: publicUrl, file_type: fileType },
      }),
      // Set as first_build_url (latest upload wins — older ones stay in attachments history)
      db.ticketPcBuildDetail.upsert({
        where: { ticket_id: ticketId },
        create: { ticket_id: ticketId, first_build_url: publicUrl },
        update: { first_build_url: publicUrl },
      }),
      db.ticketStatusLog.create({
        data: {
          ticket_id: ticketId,
          old_status: ticket.status,
          new_status: ticket.status,
          reason: "Upload foto sebelum dirakit (First Build)",
          changed_by: session.userId,
        },
      }),
    ]);

    await logActivity(session, "ticket.build_upload", "Mengunggah foto sebelum dirakit (First Build).", {
      type: "ticket",
      id: ticketId,
      label: ticket.ticket_code,
    });
    revalidatePath(`/admin/tickets/${ticketId}`);
    revalidatePath(`/technician/tickets/${ticketId}`);
    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    console.error("[FIRST BUILD UPLOAD]", err);
    return { error: checkFirstMessage("foto sebelum dirakit") };
  }
}

// ─── Upload Revision Build ─────────────────────────────────────────────────
export async function uploadRevisionBuildAction(formData: FormData) {
  const session = await requireRole("Sales", "Administrator", "Technician");
  const ticketId = formData.get("ticketId") as string;
  const file = formData.get("file") as File;

  if (!ticketId) return { error: "Ticket ID is required" };
  if (!file || file.size === 0) return { error: "No file was uploaded" };

  const ticket = await db.ticket.findUnique({
    where: { id: ticketId },
    select: {
      id: true, ticket_code: true, ticket_type: true,
      status: true, technician_id: true, sales_id: true,
      pc_build_detail: true,
    },
  });
  if (!ticket) return { error: "Ticket not found" };

  if (session.role === "Sales" && ticket.sales_id !== session.userId)
    return { error: "Unauthorized. You are not assigned to this ticket" };
  if (session.role === "Technician" && ticket.technician_id !== session.userId)
    return { error: "Unauthorized. You are not assigned to this ticket" };

  // Status check: Sales/Admin must wait until technician marks done
  if (session.role !== "Technician" && (ticket.status === "waiting" || ticket.status === "on_progress")) {
    return { error: "Cannot upload revision before the technician marks the build as done" };
  }

  // True once rows are being written: from then on a retry is not simply safe.
  let writing = false;
  try {
    // Count existing revisions so we can increment the number
    const existingRevisionCount = await db.ticketStatusLog.count({
      where: {
        ticket_id: ticketId,
        reason: { startsWith: "Uploaded PC Build Revision" },
      },
    });
    const revisionNumber = existingRevisionCount + 1;

    const ext = getExt(file.type, file.name);
    const baseName = sanitizeName(file.name);
    // e.g. revision-2_HNS-NGW-001_updated-layout.webp
    const fileName = `revision-${revisionNumber}_${ticket.ticket_code}_${baseName}.${ext}`;
    const path = `tickets/${ticketId}/${fileName}`;

    let publicUrl: string;
    try {
      publicUrl = await uploadToR2(file, path);
    } catch (err) {
      console.error("[UPLOAD ERROR]", err);
      return { error: storageFailedMessage("foto rakitan") };
    }
    writing = true;
    const fileType = getFileType(file.type);

    await Promise.all([
      // Keep in attachments for full revision history
      db.ticketAttachment.create({
        data: { ticket_id: ticketId, file_url: publicUrl, file_type: fileType },
      }),
      // Update revision_build_url to latest (all versions are in attachments history)
      db.ticketPcBuildDetail.upsert({
        where: { ticket_id: ticketId },
        create: { ticket_id: ticketId, revision_build_url: publicUrl },
        update: { revision_build_url: publicUrl },
      }),
      db.ticketStatusLog.create({
        data: {
          ticket_id: ticketId,
          old_status: ticket.status,
          new_status: ticket.status,
          reason: `Uploaded PC Build Revision #${revisionNumber}`,
          changed_by: session.userId,
        },
      }),
    ]);

    await logActivity(session, "ticket.build_upload", `Mengunggah revisi rakitan PC #${revisionNumber}.`, {
      type: "ticket",
      id: ticketId,
      label: ticket.ticket_code,
    });
    revalidatePath(`/admin/tickets/${ticketId}`);
    revalidatePath(`/technician/tickets/${ticketId}`);
    return { success: true, revisionNumber };
  } catch (err) {
    unstable_rethrow(err);
    console.error("[REVISION UPLOAD]", err);
    return { error: writing ? checkFirstMessage("foto revisi rakitan") : notSavedMessage("Foto revisi rakitan") };
  }
}

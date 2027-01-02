"use server";

import { unstable_rethrow } from "next/navigation";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/session";
import { adminUpdateTicketStatusAction } from "./admin";
import { uploadToR2, getExt, deleteFromStorage } from "@/lib/r2";
import { logActivity } from "@/lib/activity";
import { checkFirstMessage } from "@/lib/action-failure";
import { storageFailedMessage } from "@/lib/upload-limit";

export async function uploadDeliveryProofAction(formData: FormData) {
  const session = await requireRole("Sales", "Administrator");
  const ticketId = formData.get("ticketId") as string;
  const status = formData.get("status") as "handed_to_courier" | "completed";
  const file = formData.get("file") as File;
  const proofType = formData.get("proofType") as "payment" | "progress";

  if (!ticketId || !status || !file) {
    return { error: "Missing required fields" };
  }

  const ticket = await db.ticket.findUnique({
    where: { id: ticketId },
  });

  if (!ticket) return { error: "Ticket not found" };

  if (session.role === "Sales" && ticket.sales_id !== session.userId) {
    return { error: "Unauthorized. You are not assigned to this ticket" };
  }

  try {
    const ext = getExt(file.type, file.name);
    const path = `tickets/${ticketId}/${proofType}_proof-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

    let publicUrl: string;
    try {
      publicUrl = await uploadToR2(file, path);
    } catch (err) {
      console.error("[UPLOAD ERROR]", err);
      return { error: storageFailedMessage("foto bukti") };
    }

    // The status moves first. A refusal used to be dropped and answered as a
    // success: "Completed successfully" over a ticket that had not moved, its
    // proof already overwritten. Refused, nothing is recorded and the photo goes.
    const moved = await adminUpdateTicketStatusAction(ticketId, status);
    if ("error" in moved) {
      await deleteFromStorage(publicUrl);
      return { error: moved.error };
    }

    // Update ticket URL fields
    if (proofType === "payment") {
      await db.ticket.update({
        where: { id: ticketId },
        data: { payment_proof_url: publicUrl },
      });
    } else if (proofType === "progress") {
      await db.ticket.update({
        where: { id: ticketId },
        data: { progress_proof_url: publicUrl },
      });
    }

    await logActivity(
      session,
      "ticket.delivery_proof",
      `Mengunggah bukti ${proofType === "payment" ? "pembayaran" : "progres"}.`,
      { type: "ticket", id: ticketId, label: ticket.ticket_code },
    );

    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    console.error("[DELIVERY PROOF]", err);
    return { error: checkFirstMessage("bukti dan status tiket") };
  }
}

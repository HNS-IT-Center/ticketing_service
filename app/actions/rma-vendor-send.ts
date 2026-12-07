"use server";

import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { db } from "@/lib/db";
import { requireSession } from "@/lib/session";
import { logActivity } from "@/lib/activity";
import { newPublicShortCode } from "@/lib/short-code";
import { canActOnRma } from "@/lib/rma/state-machine";
import {
  VENDOR_MESSAGE_KINDS,
  defaultMessageKind,
  isVendorEvidence,
  numberedEvidence,
  offersVendorSend,
  vendorClaimMessage,
  vendorClaimSubject,
  vendorContactChannels,
  vendorEvidencePath,
  type VendorMessageInput,
  type VendorMessageKind,
} from "@/lib/rma/vendor-send";
import type { FileType, RmaStatus } from "@prisma/client";

export type VendorSendFile = { id: string; url: string; fileType: FileType; label: string; fileName: string };

export type VendorSendData = {
  rmaCode: string;
  status: RmaStatus;
  vendorName: string | null;
  whatsapp: string | null;
  email: string | null;
  evidenceUrl: string;
  defaultKind: VendorMessageKind;
  messages: Record<VendorMessageKind, { subject: string; body: string }>;
  files: VendorSendFile[];
};

async function appOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host");
  if (host) {
    const protocol = h.get("x-forwarded-proto") || (host.includes("localhost") ? "http" : "https");
    return `${protocol}://${host}`;
  }
  return (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");
}

/** The case's evidence code, issued the first time it is asked for. */
async function ensureShareCode(rmaCaseId: string, current: string | null): Promise<string> {
  if (current) return current;
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = newPublicShortCode();
    try {
      // Conditional: two people opening the dialog at once issue one code.
      await db.rmaCase.updateMany({ where: { id: rmaCaseId, vendor_share_code: null }, data: { vendor_share_code: code } });
    } catch (err) {
      // P2002 — the code is taken (practically never at 62^12). Draw again.
      if (err && typeof err === "object" && "code" in err && err.code === "P2002") continue;
      throw err;
    }
    const row = await db.rmaCase.findUnique({ where: { id: rmaCaseId }, select: { vendor_share_code: true } });
    if (row?.vendor_share_code) return row.vendor_share_code;
  }
  throw new Error("vendor share code could not be issued");
}

/**
 * Everything the "Kirim ke Vendor" dialog needs: the vendor's WhatsApp and
 * e-mail, both messages, the evidence link and the files to share. RMA desk
 * and administrators, while the case is with the vendor.
 */
export async function prepareVendorSendAction(
  rmaCaseId: string,
): Promise<{ data: VendorSendData } | { error: string }> {
  try {
    const session = await requireSession();
    if (!canActOnRma(session.role)) return { error: "Hanya tim RMA dan Administrator yang dapat mengirim klaim ke vendor." };

    const rmaCase = await db.rmaCase.findUnique({
      where: { id: rmaCaseId },
      select: {
        id: true,
        rma_code: true,
        status: true,
        vendor_share_code: true,
        vendor_name: true,
        vendor_rma_number: true,
        submitted_at: true,
        physical_condition: true,
        fault_description: true,
        test_result: true,
        vendor: { select: { name: true, contact: true } },
        ticket: {
          select: {
            device_name: true,
            device_brand: true,
            device_sn: true,
            store_location: { select: { name: true } },
            warranty_detail: { select: { purchase_date: true } },
            attachments: {
              orderBy: { created_at: "asc" },
              select: { id: true, file_url: true, file_type: true, kind: true },
            },
          },
        },
      },
    });
    if (!rmaCase) return { error: "Case tidak ditemukan." };
    if (!offersVendorSend(rmaCase.status)) {
      return { error: "Klaim dikirim ke vendor setelah case diajukan ke vendor." };
    }

    const code = await ensureShareCode(rmaCase.id, rmaCase.vendor_share_code);
    const evidenceUrl = `${await appOrigin()}${vendorEvidencePath(code)}`;
    const evidence = numberedEvidence(rmaCase.ticket.attachments.filter(isVendorEvidence));
    const { whatsapp, email } = vendorContactChannels(rmaCase.vendor?.contact);
    const vendorName = rmaCase.vendor?.name ?? rmaCase.vendor_name;

    const input: VendorMessageInput = {
      vendorName,
      rmaCode: rmaCase.rma_code,
      storeName: rmaCase.ticket.store_location?.name ?? null,
      deviceName: rmaCase.ticket.device_name,
      deviceBrand: rmaCase.ticket.device_brand,
      deviceSn: rmaCase.ticket.device_sn,
      purchaseDate: rmaCase.ticket.warranty_detail?.purchase_date ?? null,
      faultDescription: rmaCase.fault_description,
      testResult: rmaCase.test_result,
      physicalCondition: rmaCase.physical_condition,
      supplierClaimNumber: rmaCase.vendor_rma_number,
      submittedAt: rmaCase.submitted_at,
      evidenceUrl: evidence.length > 0 ? evidenceUrl : null,
      evidenceCount: evidence.length,
      senderName: session.name,
    };
    const messages = Object.fromEntries(
      VENDOR_MESSAGE_KINDS.map(({ kind }) => [
        kind,
        { subject: vendorClaimSubject(kind, input), body: vendorClaimMessage(kind, input) },
      ]),
    ) as VendorSendData["messages"];

    return {
      data: {
        rmaCode: rmaCase.rma_code,
        status: rmaCase.status,
        vendorName,
        whatsapp,
        email,
        evidenceUrl,
        defaultKind: defaultMessageKind(rmaCase.status),
        messages,
        files: evidence.map((a) => ({
          id: a.id,
          url: a.file_url,
          fileType: a.file_type,
          label: a.label,
          fileName: `${rmaCase.rma_code} - ${a.label}`,
        })),
      },
    };
  } catch (err) {
    unstable_rethrow(err);
    console.error("[RMA VENDOR SEND PREPARE ERROR]", err);
    return { error: "Gagal menyiapkan pesan untuk vendor. Coba lagi." };
  }
}

export type VendorSendChannel = "whatsapp" | "whatsapp_files" | "email" | "copy";

const CHANNEL_TEXT: Record<VendorSendChannel, string> = {
  whatsapp: "lewat WhatsApp",
  whatsapp_files: "lewat menu Bagikan (dengan file)",
  email: "lewat e-mail",
  copy: "— pesan disalin",
};

/**
 * Notes in Log Aktivitas that someone opened a send. The app cannot see
 * whether the message actually left WhatsApp or the mail app, so it says
 * "opened", not "delivered". Never throws: a lost log line must not stop a send.
 */
export async function logVendorSendAction(rmaCaseId: string, channel: VendorSendChannel, fileCount = 0): Promise<void> {
  try {
    const session = await requireSession();
    if (!canActOnRma(session.role) || !(channel in CHANNEL_TEXT)) return;
    const rmaCase = await db.rmaCase.findUnique({
      where: { id: rmaCaseId },
      select: { id: true, rma_code: true, vendor_name: true, vendor: { select: { name: true } } },
    });
    if (!rmaCase) return;
    const vendor = rmaCase.vendor?.name ?? rmaCase.vendor_name ?? "vendor";
    const files = channel === "whatsapp_files" && fileCount > 0 ? `, ${fileCount} file` : "";
    await logActivity(session, "rma.vendor_send", `Kirim klaim ke ${vendor} ${CHANNEL_TEXT[channel]}${files}`, {
      type: "rma_case",
      id: rmaCase.id,
      label: rmaCase.rma_code,
    });
  } catch (err) {
    unstable_rethrow(err);
    console.error("[RMA VENDOR SEND LOG ERROR]", err);
  }
}

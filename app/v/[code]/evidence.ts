import { db } from "@/lib/db";
import { isVendorEvidence, numberedEvidence } from "@/lib/rma/vendor-send";

/**
 * What a vendor's evidence link opens, read by its page and its download route.
 *
 * Selected field by field, like the customer's page: the unit, the
 * technician's findings and the evidence files — no customer, no phone, no
 * desk note, no vendor claim number, no invoice (lib/rma/vendor-send.ts).
 */
export async function loadVendorEvidence(code: string) {
  if (!/^[A-Za-z0-9]{8,32}$/.test(code)) return null;
  const rmaCase = await db.rmaCase.findUnique({
    where: { vendor_share_code: code },
    select: {
      rma_code: true,
      fault_description: true,
      test_result: true,
      physical_condition: true,
      submitted_at: true,
      ticket: {
        select: {
          device_name: true,
          device_brand: true,
          device_sn: true,
          store_location: { select: { name: true } },
          warranty_detail: { select: { purchase_date: true } },
          attachments: {
            orderBy: { created_at: "asc" },
            select: { id: true, file_url: true, file_type: true, kind: true, created_at: true },
          },
        },
      },
    },
  });
  if (!rmaCase) return null;
  const { attachments, ...ticket } = rmaCase.ticket;
  return {
    ...rmaCase,
    ticket,
    files: numberedEvidence(attachments.filter(isVendorEvidence)),
  };
}

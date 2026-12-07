/**
 * "Kirim ke Vendor" through the real action and the vendor's evidence loader,
 * against the local database. Fixtures under a unique prefix, removed after.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "ticketing.test", "x-forwarded-proto": "https" }),
}));

const session = { userId: "", role: "", name: "Rina RMA" };
vi.mock("@/lib/session", () => ({
  requireSession: async () => session,
  getSession: async () => session,
}));

const { db } = await import("@/lib/db");
const { prepareVendorSendAction } = await import("./rma-vendor-send");
const { loadVendorEvidence } = await import("@/app/v/[code]/evidence");

const RUN = `vsend_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const STORE_CODE = `V${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
const CUSTOMER = `${RUN} Budi Pelanggan`;

let storeId: string;
let technicianId: string;
let rmaUserId: string;
let caseId: string;
let ticketId: string;

const url = (name: string) => `https://r2.test/tickets/${RUN}/${name}`;

beforeAll(async () => {
  storeId = (await db.storeLocation.create({ data: { name: `${RUN} Store`, code: STORE_CODE }, select: { id: true } })).id;
  const mkUser = async (role: "Technician" | "RMA", tag: string) =>
    (
      await db.user.create({
        data: { name: `${RUN} ${tag}`, email: `${RUN}.${tag}@test.local`, phone_number: "+628100000000", address: "Test", role, password: "x" },
        select: { id: true },
      })
    ).id;
  technicianId = await mkUser("Technician", "tech");
  rmaUserId = await mkUser("RMA", "rma");

  const vendor = await db.vendor.create({
    data: { name: `${RUN} GMS`, handles_claims: true, contact: "6281927006000" },
    select: { id: true, name: true },
  });

  const ticket = await db.ticket.create({
    data: {
      ticket_code: `${RUN}_T1`,
      ticket_type: "warranty_claim",
      device_type: "Laptop_Office",
      status: "rma_process",
      technician_id: technicianId,
      store_location_id: storeId,
      device_name: "VIVOBOOK 14 A1400KA",
      device_brand: "ASUS",
      device_sn: "N8NRCX12345678",
      customer_name: CUSTOMER,
      customer_phone: "+6281299998888",
      is_for_self: false,
    },
    select: { id: true },
  });
  ticketId = ticket.id;

  await db.ticketAttachment.createMany({
    data: [
      { ticket_id: ticketId, file_url: url("nota-customer.jpg"), file_type: "image", kind: "invoice" },
      { ticket_id: ticketId, file_url: url("unit_1.jpg"), file_type: "image", kind: "unit_photo" },
      { ticket_id: ticketId, file_url: url(`rma-damage_${RUN}_1.jpg`), file_type: "image" },
      { ticket_id: ticketId, file_url: url(`rma-damage_${RUN}_2.mp4`), file_type: "video" },
      { ticket_id: ticketId, file_url: url(`rma-receipt_${RUN}_1.jpg`), file_type: "image" },
    ],
  });

  caseId = (
    await db.rmaCase.create({
      data: {
        rma_code: `RMA-${STORE_CODE}-2612-0001`,
        ticket_id: ticketId,
        status: "submitted_to_vendor",
        unit_ownership: "customer",
        physical_condition: "Mulus",
        fault_description: "Layar berkedip lalu mati",
        test_result: "Tes monitor eksternal normal",
        handed_over_by_id: technicianId,
        vendor_id: vendor.id,
        vendor_name: vendor.name,
        submitted_at: new Date(),
        hold_reason: "catatan internal desk",
        desk_note: "keterangan internal",
      },
      select: { id: true },
    })
  ).id;
});

beforeEach(() => {
  session.userId = rmaUserId;
  session.role = "RMA";
});

afterAll(async () => {
  await db.rmaCase.deleteMany({ where: { ticket_id: ticketId } });
  await db.ticketAttachment.deleteMany({ where: { ticket_id: ticketId } });
  await db.ticket.deleteMany({ where: { ticket_code: { startsWith: RUN } } });
  await db.vendor.deleteMany({ where: { name: { startsWith: RUN } } });
  await db.user.deleteMany({ where: { email: { startsWith: RUN } } });
  await db.storeLocation.deleteMany({ where: { id: storeId } });
  await db.$disconnect();
});

describe("prepareVendorSendAction", () => {
  it("builds the message, the link and the evidence files — no customer, no invoice", async () => {
    const res = await prepareVendorSendAction(caseId);
    if ("error" in res) throw new Error(res.error);
    const { data } = res;

    expect(data.whatsapp).toBe("6281927006000");
    expect(data.email).toBeNull();
    expect(data.defaultKind).toBe("submit");
    expect(data.evidenceUrl).toMatch(/^https:\/\/ticketing\.test\/v\/[A-Za-z0-9]{12}$/);

    expect(data.files.map((f) => f.label)).toEqual([
      "Foto unit saat diterima 1",
      "Foto pengecekan teknisi 1",
      "Video pengecekan teknisi 1",
    ]);
    expect(data.files.some((f) => f.url.includes("nota-customer") || f.url.includes("rma-receipt"))).toBe(false);

    const body = data.messages.submit.body;
    expect(body).toContain("Unit: ASUS VIVOBOOK 14 A1400KA");
    expect(body).toContain(data.evidenceUrl);
    expect(body).toContain("Rina RMA");
    for (const secret of [CUSTOMER, "Budi", "81299998888", "catatan internal", "keterangan internal"]) {
      expect(body).not.toContain(secret);
      expect(data.messages.follow_up.body).not.toContain(secret);
    }
  });

  it("issues the evidence code once", async () => {
    const a = await prepareVendorSendAction(caseId);
    const b = await prepareVendorSendAction(caseId);
    if ("error" in a || "error" in b) throw new Error("prepare failed");
    expect(a.data.evidenceUrl).toBe(b.data.evidenceUrl);
  });

  it("is the desk's only", async () => {
    session.userId = technicianId;
    session.role = "Technician";
    const res = await prepareVendorSendAction(caseId);
    expect("error" in res && res.error).toMatch(/Hanya tim RMA/);
  });

  it("is refused before the case went to the vendor", async () => {
    await db.rmaCase.update({ where: { id: caseId }, data: { status: "verified" } });
    try {
      const res = await prepareVendorSendAction(caseId);
      expect("error" in res && res.error).toMatch(/setelah case diajukan ke vendor/);
    } finally {
      await db.rmaCase.update({ where: { id: caseId }, data: { status: "submitted_to_vendor" } });
    }
  });
});

describe("loadVendorEvidence", () => {
  it("opens the case by its code and lists only the evidence", async () => {
    const row = await db.rmaCase.findUnique({ where: { id: caseId }, select: { vendor_share_code: true } });
    const evidence = await loadVendorEvidence(row!.vendor_share_code!);
    expect(evidence?.rma_code).toBe(`RMA-${STORE_CODE}-2612-0001`);
    expect(evidence?.files).toHaveLength(3);
    expect(JSON.stringify(evidence)).not.toContain(CUSTOMER);
    expect(JSON.stringify(evidence)).not.toContain("catatan internal");
  });

  it("opens nothing for an unknown or malformed code", async () => {
    expect(await loadVendorEvidence("AAAAAAAAAAAA")).toBeNull();
    expect(await loadVendorEvidence("../etc")).toBeNull();
  });
});

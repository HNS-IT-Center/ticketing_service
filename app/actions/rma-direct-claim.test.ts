/**
 * Integration tests for klaim langsung (createDirectClaimAction /
 * updateDirectClaimAction), through the real actions against the local
 * database. Fixtures carry a run prefix and are removed afterwards.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

const session = { userId: "", role: "", name: "Test User" };
vi.mock("@/lib/session", () => ({
  requireSession: async () => session,
  getSession: async () => session,
  requireRole: async (...roles: string[]) => {
    if (!roles.includes(session.role)) throw new Error("Unauthorized");
    return session;
  },
}));

const { db } = await import("@/lib/db");
const { createDirectClaimAction, updateDirectClaimAction } = await import("./rma-direct-claim");
const { transitionRmaAction } = await import("./rma");
const { EARNING_STATUS_LOG_FILTER } = await import("@/lib/kpi");

const RUN = `dctest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const STORE_CODE = `D${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
const VENDOR = `${RUN} Vendor`;

let storeId: string;
let rmaUserId: string;
let technicianId: string;
const createdTickets: string[] = [];

function form(fields: Record<string, string | string[]>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const x of Array.isArray(v) ? v : [v]) fd.append(k, x);
  return fd;
}

async function create(fields: Record<string, string | string[]>) {
  const res = await createDirectClaimAction(form({ store_location_id: storeId, ...fields }));
  if ("success" in res) {
    const c = await db.rmaCase.findUniqueOrThrow({ where: { id: res.rmaCaseId }, select: { ticket_id: true } });
    createdTickets.push(c.ticket_id);
  }
  return res;
}

beforeAll(async () => {
  const store = await db.storeLocation.create({ data: { name: `${RUN} Store`, code: STORE_CODE } });
  storeId = store.id;
  const rma = await db.user.create({
    data: { name: `${RUN} RMA`, email: `${RUN}.rma@test.local`, password: "x", role: "RMA", phone_number: "+628100000000", address: "Test" },
  });
  rmaUserId = rma.id;
  const tech = await db.user.create({
    data: { name: `${RUN} Tech`, email: `${RUN}.tech@test.local`, password: "x", role: "Technician", phone_number: "+628100000001", address: "Test" },
  });
  technicianId = tech.id;
});

afterAll(async () => {
  if (createdTickets.length) {
    await db.rmaEvent.deleteMany({ where: { rma_case: { ticket_id: { in: createdTickets } } } });
    await db.rmaCase.deleteMany({ where: { ticket_id: { in: createdTickets } } });
    await db.ticket.deleteMany({ where: { id: { in: createdTickets } } });
  }
  await db.vendor.deleteMany({ where: { name: { startsWith: RUN } } });
  await db.user.deleteMany({ where: { email: { startsWith: RUN } } });
  await db.storeLocation.deleteMany({ where: { code: STORE_CODE } });
});

describe("createDirectClaimAction", () => {
  it("refuses a technician", async () => {
    Object.assign(session, { userId: technicianId, role: "Technician" });
    const res = await create({ stage: "pending_verification", unit_ownership: "store_stock", device_name: "X" });
    expect(res).toEqual({ error: expect.stringContaining("Hanya tim RMA") });
  });

  it("records a back-dated store-stock claim at the vendor, earning nothing", async () => {
    Object.assign(session, { userId: rmaUserId, role: "RMA" });
    const res = await create({
      stage: "in_vendor_process",
      unit_ownership: "store_stock",
      device_name: "ZZ MONITOR",
      device_sn: "SN-1",
      legacy_claim_code: "ITR-2606003",
      claim_date: "2026-06-03",
      submitted_date: "2026-06-10",
      vendor_name: VENDOR,
      fault_description: "Dead pixel",
    });
    if (!("success" in res)) throw new Error(res.error);
    expect(res.rmaCode).toMatch(new RegExp(`^RMA-${STORE_CODE}-2606-\\d{4}$`));

    const c = await db.rmaCase.findUniqueOrThrow({
      where: { id: res.rmaCaseId },
      include: { events: true, ticket: { include: { status_logs: true } }, vendor: true },
    });
    expect(c.direct_entry).toBe(true);
    expect(c.legacy_claim_code).toBe("ITR-2606003");
    expect(c.status).toBe("in_vendor_process");
    // 2026-06-03 in WIB is 2026-06-02T17:00Z.
    expect(c.created_at.toISOString()).toBe("2026-06-02T17:00:00.000Z");
    expect(c.submitted_at?.toISOString()).toBe("2026-06-09T17:00:00.000Z");
    expect(c.vendor?.handles_claims).toBe(true);
    expect(c.ticket.status).toBe("rma_process");
    expect(c.ticket.technician_id).toBeNull();
    expect(c.ticket.customer_name).toBeNull();
    expect(c.ticket.points_excluded_at).not.toBeNull();
    expect(c.events).toHaveLength(1);
    expect(c.events[0]).toMatchObject({ from_status: null, to_status: "in_vendor_process" });
    // The KPI filter skips it: no one is paid for a claim nobody examined.
    const earning = await db.ticketStatusLog.count({ where: { ticket_id: c.ticket_id, ...EARNING_STATUS_LOG_FILTER } });
    expect(earning).toBe(0);
  });

  it("asks for nothing but stage and unit, and marks an unknown customer", async () => {
    Object.assign(session, { userId: rmaUserId, role: "RMA" });
    expect(await create({ stage: "pending_verification", unit_ownership: "customer" })).toEqual({
      error: "Nama barang wajib diisi.",
    });
    const res = await create({ stage: "pending_verification", unit_ownership: "customer", device_name: "ZZ LAPTOP" });
    if (!("success" in res)) throw new Error(res.error);
    const t = await db.ticket.findFirstOrThrow({ where: { rma_case: { id: res.rmaCaseId } } });
    expect(t.customer_name).toBe("Customer belum diisi");
  });

  it("refuses a future date and files not uploaded by this user", async () => {
    Object.assign(session, { userId: rmaUserId, role: "RMA" });
    const future = await create({
      stage: "pending_verification",
      unit_ownership: "store_stock",
      device_name: "X",
      claim_date: "2099-01-01",
    });
    expect(future).toEqual({ error: expect.stringContaining("masa depan") });
    const foreign = await create({
      stage: "pending_verification",
      unit_ownership: "store_stock",
      device_name: "X",
      unit_photo_urls: "https://evil.example/x.jpg",
    });
    expect(foreign).toEqual({ error: "Lampiran tidak dikenal. Unggah ulang filenya." });
  });
});

describe("a klaim langsung moves on without its missing data", () => {
  it("verifies a store-stock claim without the transfer number", async () => {
    Object.assign(session, { userId: rmaUserId, role: "RMA" });
    const res = await create({ stage: "pending_verification", unit_ownership: "store_stock", device_name: "ZZ SSD" });
    if (!("success" in res)) throw new Error(res.error);
    const fd = form({ rmaCaseId: res.rmaCaseId, toStatus: "verified" });
    const moved = await transitionRmaAction(fd);
    // A store-stock claim opened normally needs its transfer number here; one
    // entered from old notes is completed from the case page later instead.
    expect(moved).toEqual({ success: true, status: "verified" });
  });
});

describe("updateDirectClaimAction", () => {
  it("fills, clears and moves the claim date, and leaves an untouched vendor alone", async () => {
    Object.assign(session, { userId: rmaUserId, role: "RMA" });
    const res = await create({
      stage: "submitted_to_vendor",
      unit_ownership: "store_stock",
      device_name: "ZZ VGA",
      claim_date: "2026-07-01",
      vendor_name: VENDOR,
      shipping_tracking: "RESI-1",
    });
    if (!("success" in res)) throw new Error(res.error);

    const upd = await updateDirectClaimAction(
      form({
        rma_case_id: res.rmaCaseId,
        stock_transfer_number: "IT.2026.07.00001",
        shipping_tracking: "",
        vendor_name: VENDOR.toUpperCase(),
        claim_date: "2026-06-20",
      }),
    );
    expect(upd).toEqual({ success: true, changed: 3 });
    const c = await db.rmaCase.findUniqueOrThrow({ where: { id: res.rmaCaseId }, include: { ticket: { include: { status_logs: true } } } });
    expect(c.stock_transfer_number).toBe("IT.2026.07.00001");
    expect(c.shipping_tracking).toBeNull();
    expect(c.vendor_name).toBe(VENDOR);
    expect(c.ticket.created_at.toISOString()).toBe("2026-06-19T17:00:00.000Z");
    expect(c.handed_over_at.toISOString()).toBe("2026-06-19T17:00:00.000Z");
    expect(c.ticket.status_logs[0].created_at.toISOString()).toBe("2026-06-19T17:00:00.000Z");
  });

  it("refuses a case that was not entered directly", async () => {
    Object.assign(session, { userId: rmaUserId, role: "RMA" });
    const other = await db.rmaCase.findFirst({ where: { direct_entry: false }, select: { id: true } });
    if (!other) return;
    expect(await updateDirectClaimAction(form({ rma_case_id: other.id, device_sn: "X" }))).toEqual({
      error: "Hanya klaim langsung yang dilengkapi dari sini.",
    });
  });
});

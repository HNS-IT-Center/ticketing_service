/**
 * Integration tests for the RMA server actions.
 *
 * These run against the local Postgres container — vitest.setup.ts aborts the
 * whole run if DATABASE_URL points anywhere but this machine. Every test builds
 * its own fixtures under a unique prefix and afterAll removes them, so no
 * seeded or pre-existing row is touched.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

// lib/db.ts imports "server-only", which throws outside a React Server Component.
vi.mock("server-only", () => ({}));

// revalidatePath needs a request context these tests do not have.
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

// R2 is a network dependency; the actions only care about the returned URL.
// The type helpers do follow the mime type, so a test can tell an uploaded
// damage photo apart from an uploaded invoice.
vi.mock("@/lib/r2", () => ({
  uploadToR2: vi.fn(async (file: File) =>
    file.type.startsWith("image/")
      ? "https://r2.test/uploaded-damage.jpg"
      : file.type.startsWith("video/")
        ? "https://r2.test/uploaded-damage.mp4"
        : "https://r2.test/uploaded-invoice.pdf"
  ),
  getExt: (mime: string) =>
    mime.startsWith("image/") ? "jpg" : mime.startsWith("video/") ? "mp4" : "pdf",
  // Mirrors the real getFileType in lib/r2.ts, including its three-way split —
  // and its quirk of calling everything that is neither image nor video "pdf".
  getFileType: (mime: string) =>
    mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : "pdf",
  deleteFromStorage: vi.fn(async () => true),
}));

// updateTicketStatusAction, imported below for the credit-parity test, fires
// this without awaiting it. rma.ts itself sends no email.
vi.mock("@/lib/email", () => ({
  sendTicketStatusEmail: vi.fn(async () => undefined),
  EMAIL_MILESTONES: [],
}));

// Mutable session the tests swap between roles.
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
const { handoverToRmaAction, transitionRmaAction, submitHoldEvidenceAction, changeRmaOwnershipAction, fillClaimStockDataAction, updateRmaDeskNoteAction } = await import("./rma");
const { updateTicketStatusAction } = await import("./technician");

const RUN = `rmatest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
// A typed claim vendor now joins the vendor list, so the names carry the run
// prefix and are removed with everything else.
const ASUS = `${RUN} Asus`;
// Store codes are alphanumeric in production (e.g. "NGW") and feed straight into
// rma_code, so the fixture uses the same shape rather than the RUN prefix.
const STORE_CODE = `T${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

let storeId: string;
let technicianId: string;
let otherTechnicianId: string;
let rmaUserId: string;
let adminId: string;

/** A fresh warranty_claim ticket assigned to `technicianId` and in progress. */
const intakeInvoiceUrl = (ticketId: string) => `https://r2.test/intake-invoice-${ticketId}.pdf`;

async function makeTicket(
  overrides: {
    status?: "waiting" | "on_progress";
    ticket_type?: "warranty_claim" | "service";
    withInvoice?: boolean;
  } = {}
) {
  const ticket = await db.ticket.create({
    data: {
      ticket_code: `${RUN}_${Math.random().toString(36).slice(2, 10)}`,
      ticket_type: overrides.ticket_type ?? "warranty_claim",
      device_type: "Laptop_Gaming",
      status: overrides.status ?? "on_progress",
      technician_id: technicianId,
      store_location_id: storeId,
      device_sn: "SN-TEST-0001",
    },
    select: { id: true, ticket_code: true },
  });

  // Intake attaches the invoice through the normal attachment mechanism, which
  // is what the handover form later points at.
  if (overrides.withInvoice !== false) {
    await db.ticketAttachment.create({
      data: { ticket_id: ticket.id, file_url: intakeInvoiceUrl(ticket.id), file_type: "pdf" },
    });
  }
  return ticket;
}

/** A JPEG the action will accept as a damage photo. */
export function photo(name = "kerusakan.jpg") {
  return new File([new Uint8Array([0xff, 0xd8, 0xff])], name, { type: "image/jpeg" });
}

/** Service form payload that passes every validation. */
function validForm(ticketId: string, extra: Record<string, string> = {}) {
  const fd = new FormData();
  fd.append("ticketId", ticketId);
  fd.append("unit_ownership", "customer");
  fd.append("sn_verified", "1");
  fd.append("physical_condition", "Lecet ringan di sudut kiri");
  fd.append("fault_description", "Layar berkedip saat booting");
  fd.append("test_result", "Reproduksi konsisten pada 3 kali percobaan");
  fd.append("purchase_invoice_url", intakeInvoiceUrl(ticketId));
  // Both mandatory since the eligibility decision moved to the RMA desk: the
  // desk judges on the technician's evidence, not on their word.
  fd.append("damage_files", photo());
  fd.append("recommended_eligible", "yes");
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  return fd;
}

function transitionForm(rmaCaseId: string, toStatus: string, extra: Record<string, string> = {}) {
  const fd = new FormData();
  fd.append("rmaCaseId", rmaCaseId);
  fd.append("toStatus", toStatus);
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  return fd;
}

/** Drive a case to a given status using the real action, as RMA staff. */
async function driveTo(rmaCaseId: string, path: [string, Record<string, string>][]) {
  const previous = { ...session };
  session.userId = rmaUserId;
  session.role = "RMA";
  for (const [to, extra] of path) {
    const result = await transitionRmaAction(transitionForm(rmaCaseId, to, extra));
    if ("error" in result && result.error) throw new Error(`driveTo ${to}: ${result.error}`);
  }
  Object.assign(session, previous);
}

beforeAll(async () => {
  const store = await db.storeLocation.create({
    data: { name: `${RUN} Store`, code: STORE_CODE },
    select: { id: true },
  });
  storeId = store.id;

  const mkUser = async (role: "Technician" | "RMA" | "Administrator", tag: string) =>
    (
      await db.user.create({
        data: {
          name: `${RUN} ${tag}`,
          email: `${RUN}.${tag}@test.local`,
          phone_number: "+628100000000",
          address: "Test",
          role,
          password: "x",
        },
        select: { id: true },
      })
    ).id;

  technicianId = await mkUser("Technician", "tech");
  otherTechnicianId = await mkUser("Technician", "tech2");
  rmaUserId = await mkUser("RMA", "rma");
  adminId = await mkUser("Administrator", "admin");
});

// Each test starts as the assigned technician unless it says otherwise.
beforeEach(() => {
  session.userId = technicianId;
  session.role = "Technician";
});

afterAll(async () => {
  const tickets = await db.ticket.findMany({
    where: { ticket_code: { startsWith: RUN } },
    select: { id: true },
  });
  const ticketIds = tickets.map((t) => t.id);
  const userIds = [technicianId, otherTechnicianId, rmaUserId, adminId].filter(Boolean);

  if (ticketIds.length > 0) {
    const cases = await db.rmaCase.findMany({
      where: { ticket_id: { in: ticketIds } },
      select: { id: true },
    });
    const caseIds = cases.map((c) => c.id);
    if (caseIds.length > 0) {
      await db.rmaEvent.deleteMany({ where: { rma_case_id: { in: caseIds } } });
      await db.rmaCase.deleteMany({ where: { id: { in: caseIds } } });
    }
    await db.notification.deleteMany({ where: { ticket_id: { in: ticketIds } } });
    await db.ticketStatusLog.deleteMany({ where: { ticket_id: { in: ticketIds } } });
    await db.ticketAttachment.deleteMany({ where: { ticket_id: { in: ticketIds } } });
    await db.ticket.deleteMany({ where: { id: { in: ticketIds } } });
  }
  // Handover credits the technician, so a performance row now points at the
  // fixture user and blocks the delete.
  await db.technicianPerformance.deleteMany({
    where: { technician_id: { in: userIds } },
  });

  // Deleted by prefix, not by the id list above. Tests that build an extra
  // user inline — the stranger who may not submit hold evidence — never
  // reached that list, so one technician survived every run and the local
  // database had collected five of them by 2026-10-03. The prefix cannot
  // drift from the fixtures the way a hand-kept list does.
  await db.user.deleteMany({ where: { email: { startsWith: RUN } } });
  await db.vendor.deleteMany({ where: { name: { startsWith: RUN } } });
  await db.storeLocation.deleteMany({ where: { id: storeId } });
  await db.$disconnect();
});

// ─────────────────────────────────────────────────────────────────────────────

describe("handoverToRmaAction — authorization", () => {
  it("refuses a technician who is not assigned to the ticket", async () => {
    const ticket = await makeTicket();
    session.userId = otherTechnicianId;
    const result = await handoverToRmaAction(validForm(ticket.id));
    expect(result).toMatchObject({ error: expect.stringContaining("assigned technician") });
  });

  it("allows an Administrator who is not the assigned technician", async () => {
    const ticket = await makeTicket();
    session.userId = adminId;
    session.role = "Administrator";
    const result = await handoverToRmaAction(validForm(ticket.id));
    expect(result).toMatchObject({ success: true });
  });
});

describe("handoverToRmaAction — preconditions", () => {
  it("refuses a ticket that is not a warranty claim", async () => {
    const ticket = await makeTicket({ ticket_type: "service" });
    const result = await handoverToRmaAction(validForm(ticket.id));
    expect(result).toMatchObject({ error: expect.stringContaining("warranty claim") });
  });

  it("refuses a ticket that is not in progress", async () => {
    const ticket = await makeTicket({ status: "waiting" });
    const result = await handoverToRmaAction(validForm(ticket.id));
    expect(result).toMatchObject({ error: expect.stringContaining("in progress") });
  });

  it("refuses an unknown ticket", async () => {
    const result = await handoverToRmaAction(validForm("does-not-exist"));
    expect(result).toMatchObject({ error: "Ticket not found" });
  });
});

describe("handoverToRmaAction — service form validation", () => {
  it("refuses when the serial number has not been verified", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.set("sn_verified", "0");
    const result = await handoverToRmaAction(fd);
    expect(result).toMatchObject({ error: expect.stringContaining("Serial number") });

    // nothing was written
    expect(await db.rmaCase.count({ where: { ticket_id: ticket.id } })).toBe(0);
    const after = await db.ticket.findUnique({ where: { id: ticket.id }, select: { status: true } });
    expect(after?.status).toBe("on_progress");
  });

  it("refuses a customer-owned unit with no invoice at all", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.delete("purchase_invoice_url");
    const result = await handoverToRmaAction(fd);
    expect(result).toMatchObject({ error: expect.stringContaining("invoice") });
    expect(await db.rmaCase.count({ where: { ticket_id: ticket.id } })).toBe(0);
  });

  it("accepts a customer-owned unit when intake already attached the invoice", async () => {
    const ticket = await makeTicket();
    const result = await handoverToRmaAction(validForm(ticket.id));
    expect(result).toMatchObject({ success: true });

    const rmaCase = await db.rmaCase.findUnique({
      where: { ticket_id: ticket.id },
      select: { purchase_invoice_url: true },
    });
    // reused the intake URL, no new upload
    expect(rmaCase?.purchase_invoice_url).toBe(intakeInvoiceUrl(ticket.id));
  });

  it("uploads a new invoice only when intake did not provide one", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.delete("purchase_invoice_url");
    fd.append("invoice_files", new File(["pdf-bytes"], "nota.pdf", { type: "application/pdf" }));

    const result = await handoverToRmaAction(fd);
    expect(result).toMatchObject({ success: true });

    const rmaCase = await db.rmaCase.findUnique({
      where: { ticket_id: ticket.id },
      select: { purchase_invoice_url: true },
    });
    expect(rmaCase?.purchase_invoice_url).toBe("https://r2.test/uploaded-invoice.pdf");

    // also surfaced in the ticket's normal attachment list, alongside the
    // intake attachment and the damage photo the handover now requires
    const attachments = await db.ticketAttachment.count({
      where: { ticket_id: ticket.id, file_type: "pdf" },
    });
    expect(attachments).toBe(2); // intake invoice + the newly uploaded one
  });

  it("refuses an invoice URL that belongs to a different ticket", async () => {
    const mine = await makeTicket();
    const theirs = await makeTicket();

    const fd = validForm(mine.id);
    fd.set("purchase_invoice_url", intakeInvoiceUrl(theirs.id));

    const result = await handoverToRmaAction(fd);
    expect(result).toMatchObject({
      error: expect.stringContaining("not an attachment of this ticket"),
    });
    expect(await db.rmaCase.count({ where: { ticket_id: mine.id } })).toBe(0);
  });

  it("refuses an arbitrary invoice URL the client made up", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.set("purchase_invoice_url", "https://evil.test/not-ours.pdf");

    const result = await handoverToRmaAction(fd);
    expect(result).toMatchObject({
      error: expect.stringContaining("not an attachment of this ticket"),
    });
    expect(await db.rmaCase.count({ where: { ticket_id: ticket.id } })).toBe(0);
  });

  it("refuses a store stock unit with no stock origin", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.set("unit_ownership", "store_stock");
    fd.delete("purchase_invoice_url");
    const result = await handoverToRmaAction(fd);
    expect(result).toMatchObject({ error: expect.stringContaining("Stock origin") });
  });

  it("accepts the long free text a technician types on a phone", async () => {
    // Production, 2026-10-16: a handover failed with the generic server error.
    // `test_result` was VARCHAR(191) while every other field of the same form
    // was TEXT, and STRICT_TRANS_TABLES turns an over-long value into an error.
    const ticket = await makeTicket();
    const long = "Tes stres 30 menit, layar berkedip di menit ke-12. ".repeat(12);
    const fd = validForm(ticket.id, {
      test_result: long,
      physical_condition: long,
      fault_description: long,
    });
    const result = await handoverToRmaAction(fd);
    expect(result).toMatchObject({ success: true });
    const saved = await db.rmaCase.findUnique({
      where: { ticket_id: ticket.id },
      select: { test_result: true },
    });
    expect(saved?.test_result).toBe(long.trim());
  });

  it("accepts a store stock unit with a stock origin and no invoice", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.set("unit_ownership", "store_stock");
    fd.set("stock_origin", "Gudang Nagoya rak B3");
    fd.delete("purchase_invoice_url");
    const result = await handoverToRmaAction(fd);
    expect(result).toMatchObject({ success: true });
  });

  it("takes ownership from intake, not from the handover form", async () => {
    // Intake said store stock; a stale or tampered form saying "customer" with
    // no invoice must neither win nor be refused for the missing invoice.
    const ticket = await makeTicket({ withInvoice: false });
    await db.ticketWarrantyDetail.create({
      data: { ticket_id: ticket.id, unit_ownership: "store_stock", stock_origin: "Gudang Batam Center" },
    });
    const fd = validForm(ticket.id);
    fd.set("unit_ownership", "customer");
    fd.delete("purchase_invoice_url");

    const result = await handoverToRmaAction(fd);
    expect(result).toMatchObject({ success: true });
    const rmaCase = await db.rmaCase.findUnique({
      where: { ticket_id: ticket.id },
      select: { unit_ownership: true, stock_origin: true },
    });
    expect(rmaCase).toEqual({ unit_ownership: "store_stock", stock_origin: "Gudang Batam Center" });
  });

  it.each([
    ["physical_condition", "Physical condition"],
    ["fault_description", "Fault description"],
    ["test_result", "Test result"],
  ])("refuses when %s is blank", async (field, label) => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.set(field, "   ");
    const result = await handoverToRmaAction(fd);
    expect(result).toMatchObject({ error: expect.stringContaining(label) });
  });
});

describe("handoverToRmaAction — effects and idempotence", () => {
  it("writes the case, the first event, the ticket status and the status log", async () => {
    const ticket = await makeTicket();
    const result = await handoverToRmaAction(validForm(ticket.id));
    expect(result).toMatchObject({ success: true });

    const rmaCase = await db.rmaCase.findUnique({
      where: { ticket_id: ticket.id },
      select: {
        id: true,
        rma_code: true,
        status: true,
        handed_over_by_id: true,
        events: { select: { from_status: true, to_status: true, actor_id: true } },
      },
    });
    expect(rmaCase?.status).toBe("pending_verification");
    expect(rmaCase?.handed_over_by_id).toBe(technicianId);
    expect(rmaCase?.rma_code).toMatch(/^RMA-[A-Z0-9]+-\d{4}-\d{4}$/);
    expect(rmaCase?.events).toHaveLength(1);
    expect(rmaCase?.events[0]).toMatchObject({ from_status: null, to_status: "pending_verification" });

    const after = await db.ticket.findUnique({
      where: { id: ticket.id },
      select: { status: true, work_completed_at: true },
    });
    expect(after?.status).toBe("rma_process");
    expect(after?.work_completed_at).toBeInstanceOf(Date);

    const log = await db.ticketStatusLog.findFirst({
      where: { ticket_id: ticket.id, new_status: "rma_process" },
      select: { old_status: true, changed_by: true },
    });
    expect(log).toMatchObject({ old_status: "on_progress", changed_by: technicianId });
  });

  it("refuses a second handover of the same ticket", async () => {
    const ticket = await makeTicket();
    expect(await handoverToRmaAction(validForm(ticket.id))).toMatchObject({ success: true });

    // The ticket is now rma_process, so the status guard fires first.
    const second = await handoverToRmaAction(validForm(ticket.id));
    expect(second).toMatchObject({ error: expect.stringContaining("in progress") });
    expect(await db.rmaCase.count({ where: { ticket_id: ticket.id } })).toBe(1);
  });

  it("issues sequential rma_codes within the same store and month", async () => {
    const a = await makeTicket();
    const b = await makeTicket();
    const ra = await handoverToRmaAction(validForm(a.id));
    const rb = await handoverToRmaAction(validForm(b.id));
    expect(ra).toMatchObject({ success: true });
    expect(rb).toMatchObject({ success: true });

    const seq = (code: string) => parseInt(code.slice(code.lastIndexOf("-") + 1), 10);
    if ("rmaCode" in ra && "rmaCode" in rb && ra.rmaCode && rb.rmaCode) {
      expect(seq(rb.rmaCode)).toBe(seq(ra.rmaCode) + 1);
    }
  });
});

describe("handoverToRmaAction — evidence and recommendation", () => {
  // The RMA desk decides eligibility now, so the handover has to carry enough
  // for it to decide on.

  it("refuses a handover with no damage photo", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.delete("damage_files");

    expect(await handoverToRmaAction(fd)).toMatchObject({
      error: expect.stringContaining("foto"),
    });
    expect(await db.rmaCase.count({ where: { ticket_id: ticket.id } })).toBe(0);
  });

  it("accepts a video — an intermittent fault is what a still cannot show", async () => {
    // This used to be refused. The desk kept holding cases waiting for a video
    // the technician had no way to attach, so video now counts as evidence.
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.delete("damage_files");
    fd.append("damage_files", new File(["mp4"], "rusak.mp4", { type: "video/mp4" }));

    expect(await handoverToRmaAction(fd)).toMatchObject({ success: true });
    expect(await db.rmaCase.count({ where: { ticket_id: ticket.id } })).toBe(1);
  });

  it("stores a video attachment as file_type video, so the case page plays it", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.delete("damage_files");
    fd.append("damage_files", new File(["mp4"], "rusak.mp4", { type: "video/mp4" }));
    await handoverToRmaAction(fd);

    const attachments = await db.ticketAttachment.findMany({
      where: { ticket_id: ticket.id },
      select: { file_type: true },
    });
    expect(attachments.some((a) => a.file_type === "video")).toBe(true);
  });

  it("still refuses a file that is neither image nor video", async () => {
    // The desk must get something it can look at — a PDF or a text file is not
    // evidence of a scratch.
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.delete("damage_files");
    fd.append("damage_files", new File(["halo"], "catatan.txt", { type: "text/plain" }));

    expect(await handoverToRmaAction(fd)).toMatchObject({
      error: expect.stringContaining("gambar atau video"),
    });
    expect(await db.rmaCase.count({ where: { ticket_id: ticket.id } })).toBe(0);
  });

  it("refuses more than five photos", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.delete("damage_files");
    for (let i = 0; i < 6; i++) fd.append("damage_files", photo(`foto-${i}.jpg`));

    expect(await handoverToRmaAction(fd)).toMatchObject({
      error: expect.stringContaining("Maksimal"),
    });
  });

  it("accepts five", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.delete("damage_files");
    for (let i = 0; i < 5; i++) fd.append("damage_files", photo(`foto-${i}.jpg`));

    expect(await handoverToRmaAction(fd)).toMatchObject({ success: true });
    expect(
      await db.ticketAttachment.count({ where: { ticket_id: ticket.id, file_type: "image" } })
    ).toBe(5);
  });

  it("stores the photos as ticket attachments, so the case page can show them", async () => {
    const ticket = await makeTicket();
    expect(await handoverToRmaAction(validForm(ticket.id))).toMatchObject({ success: true });

    const images = await db.ticketAttachment.findMany({
      where: { ticket_id: ticket.id, file_type: "image" },
      select: { file_url: true },
    });
    expect(images).toHaveLength(1);
    expect(images[0].file_url).toBe("https://r2.test/uploaded-damage.jpg");
  });

  it("refuses a handover with no recommendation", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.delete("recommended_eligible");

    expect(await handoverToRmaAction(fd)).toMatchObject({
      error: expect.stringContaining("Rekomendasi"),
    });
  });

  it("refuses a recommendation that is neither yes nor no", async () => {
    const ticket = await makeTicket();
    expect(
      await handoverToRmaAction(validForm(ticket.id, { recommended_eligible: "mungkin" })),
    ).toMatchObject({ error: expect.stringContaining("Rekomendasi") });
  });

  it("records the recommendation and its note", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id, {
      recommended_eligible: "no",
      recommendation_note: "  Ada bekas cairan di board  ",
    });
    expect(await handoverToRmaAction(fd)).toMatchObject({ success: true });

    expect(
      await db.rmaCase.findUnique({
        where: { ticket_id: ticket.id },
        select: { recommended_eligible: true, recommendation_note: true },
      }),
    ).toEqual({ recommended_eligible: false, recommendation_note: "Ada bekas cairan di board" });
  });

  it("requires a note when the recommendation is 'not eligible'", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id, { recommended_eligible: "no" });
    fd.delete("recommendation_note");

    expect(await handoverToRmaAction(fd)).toMatchObject({
      error: expect.stringContaining("Catatan wajib"),
    });
    expect(await db.rmaCase.count({ where: { ticket_id: ticket.id } })).toBe(0);
  });

  it("does not accept whitespace as that note", async () => {
    const ticket = await makeTicket();
    expect(
      await handoverToRmaAction(
        validForm(ticket.id, { recommended_eligible: "no", recommendation_note: "   " }),
      ),
    ).toMatchObject({ error: expect.stringContaining("Catatan wajib") });
  });

  it("does not require a note when the recommendation is 'eligible'", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id, { recommended_eligible: "yes" });
    fd.delete("recommendation_note");

    expect(await handoverToRmaAction(fd)).toMatchObject({ success: true });
  });

  it("leaves the note null when it is blank", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id, { recommendation_note: "   " });
    expect(await handoverToRmaAction(fd)).toMatchObject({ success: true });

    expect(
      (await db.rmaCase.findUnique({
        where: { ticket_id: ticket.id },
        select: { recommendation_note: true },
      }))?.recommendation_note,
    ).toBeNull();
  });

  it("a recommendation of 'not eligible' still opens a normal case", async () => {
    // It is advice, not a verdict: the case enters the queue either way and the
    // desk is free to disagree.
    const ticket = await makeTicket({ withInvoice: true });
    expect(
      await handoverToRmaAction(
        validForm(ticket.id, {
          recommended_eligible: "no",
          recommendation_note: "Ada bekas benturan di casing",
        }),
      ),
    ).toMatchObject({ success: true });

    const rmaCase = await db.rmaCase.findUnique({
      where: { ticket_id: ticket.id },
      select: { status: true },
    });
    expect(rmaCase?.status).toBe("pending_verification");

    const after = await db.ticket.findUnique({
      where: { id: ticket.id },
      select: { status: true },
    });
    expect(after?.status).toBe("rma_process");

    // And nothing has prejudged the claim.
    expect(
      (await db.ticketWarrantyDetail.findUnique({
        where: { ticket_id: ticket.id },
        select: { claim_eligible: true },
      }))?.claim_eligible,
    ).not.toBe(false);
  });
});

describe("transitionRmaAction — the desk turns a claim down", () => {
  /** Hand a ticket over and return its case id. */
  async function openCase(overrides: Record<string, string> = {}) {
    const ticket = await makeTicket();
    expect(await handoverToRmaAction(validForm(ticket.id, overrides))).toMatchObject({
      success: true,
    });
    const rmaCase = await db.rmaCase.findUnique({
      where: { ticket_id: ticket.id },
      select: { id: true },
    });
    session.userId = rmaUserId;
    session.role = "RMA";
    return { ticketId: ticket.id, caseId: rmaCase!.id };
  }

  function ineligibleForm(caseId: string, opts: { reason?: string; photos?: number } = {}) {
    const fd = new FormData();
    fd.append("rmaCaseId", caseId);
    fd.append("toStatus", "ineligible");
    if (opts.reason !== undefined) fd.append("ineligibility_reason", opts.reason);
    else fd.append("ineligibility_reason", "Kerusakan akibat cairan, di luar cakupan garansi");
    for (let i = 0; i < (opts.photos ?? 1); i++) fd.append("damage_files", photo(`bukti-${i}.jpg`));
    return fd;
  }

  it("refuses without a reason", async () => {
    const { caseId } = await openCase();
    expect(await transitionRmaAction(ineligibleForm(caseId, { reason: "" }))).toMatchObject({
      error: expect.any(String),
    });

    expect(
      (await db.rmaCase.findUnique({ where: { id: caseId }, select: { status: true } }))?.status,
    ).toBe("pending_verification");
  });

  it("refuses without a photo", async () => {
    const { caseId } = await openCase();
    expect(await transitionRmaAction(ineligibleForm(caseId, { photos: 0 }))).toMatchObject({
      error: expect.stringContaining("foto"),
    });
  });

  it("marks the claim ineligible and records the reason", async () => {
    const { ticketId, caseId } = await openCase();
    expect(await transitionRmaAction(ineligibleForm(caseId))).toMatchObject({ success: true });

    expect(
      await db.ticketWarrantyDetail.findUnique({
        where: { ticket_id: ticketId },
        select: { claim_eligible: true, ineligibility_reason: true },
      }),
    ).toEqual({
      claim_eligible: false,
      ineligibility_reason: "Kerusakan akibat cairan, di luar cakupan garansi",
    });
  });

  it("hands the ticket back so the unit can be returned", async () => {
    const { ticketId, caseId } = await openCase();
    await transitionRmaAction(ineligibleForm(caseId));

    expect(
      (await db.ticket.findUnique({ where: { id: ticketId }, select: { status: true } }))?.status,
    ).toBe("done");

    const log = await db.ticketStatusLog.findFirst({
      where: { ticket_id: ticketId, new_status: "done" },
      select: { old_status: true, reason: true },
    });
    expect(log?.old_status).toBe("rma_process");
    expect(log?.reason).toContain("tidak layak");
  });

  it("is terminal — the case cannot move on afterwards", async () => {
    const { caseId } = await openCase();
    await transitionRmaAction(ineligibleForm(caseId));

    const fd = new FormData();
    fd.append("rmaCaseId", caseId);
    fd.append("toStatus", "verified");
    expect(await transitionRmaAction(fd)).toMatchObject({ error: expect.any(String) });
  });

  it("credits the technician nothing extra — the handover already paid", async () => {
    const { caseId } = await openCase();
    const before = await db.technicianPerformance.findUnique({
      where: { technician_id: technicianId },
      select: { tickets_handled: true, success_count: true, total_points_completed: true },
    });

    await transitionRmaAction(ineligibleForm(caseId));

    expect(
      await db.technicianPerformance.findUnique({
        where: { technician_id: technicianId },
        select: { tickets_handled: true, success_count: true, total_points_completed: true },
      }),
    ).toEqual(before);
  });

  it("does not disturb the vendor decision field", async () => {
    // `rejected` means the vendor turned it down; this claim never reached one.
    const { caseId } = await openCase();
    await transitionRmaAction(ineligibleForm(caseId));

    expect(
      (await db.rmaCase.findUnique({ where: { id: caseId }, select: { decision: true } }))
        ?.decision,
    ).toBeNull();
  });

  it("can be reached from on_hold as well", async () => {
    const { caseId } = await openCase();
    const hold = new FormData();
    hold.append("rmaCaseId", caseId);
    hold.append("toStatus", "on_hold");
    hold.append("hold_reason_code", "missing_purchase_invoice");
    expect(await transitionRmaAction(hold)).toMatchObject({ success: true });

    expect(await transitionRmaAction(ineligibleForm(caseId))).toMatchObject({ success: true });
  });

  it("can be reached from verified as well", async () => {
    const { caseId } = await openCase();
    const verify = new FormData();
    verify.append("rmaCaseId", caseId);
    verify.append("toStatus", "verified");
    expect(await transitionRmaAction(verify)).toMatchObject({ success: true });

    expect(await transitionRmaAction(ineligibleForm(caseId))).toMatchObject({ success: true });
  });

  it("cannot be reached once the unit is already at the vendor", async () => {
    const { caseId } = await openCase();
    for (const [to, extra] of [
      ["verified", {}],
      ["submitted_to_vendor", { vendor_name: `${ASUS} Service Center`, vendor_rma_number: "V-1" }],
    ] as const) {
      const fd = new FormData();
      fd.append("rmaCaseId", caseId);
      fd.append("toStatus", to);
      for (const [k, v] of Object.entries(extra)) fd.append(k, v as string);
      expect(await transitionRmaAction(fd), to).toMatchObject({ success: true });
    }

    expect(await transitionRmaAction(ineligibleForm(caseId))).toMatchObject({
      error: expect.any(String),
    });
  });
});

describe("handoverToRmaAction — technician KPI", () => {
  /** The stored counters for the assigned technician, or zeros. */
  async function perf() {
    const row = await db.technicianPerformance.findUnique({
      where: { technician_id: technicianId },
      select: { tickets_handled: true, success_count: true, failed_count: true, total_points_completed: true },
    });
    return (
      row ?? { tickets_handled: 0, success_count: 0, failed_count: 0, total_points_completed: 0 }
    );
  }

  it("credits the assigned technician at handover, not when the case closes", async () => {
    const before = await perf();
    const ticket = await makeTicket();
    expect(await handoverToRmaAction(validForm(ticket.id))).toMatchObject({ success: true });

    const after = await perf();
    // warranty_claim is worth 2 points -- see lib/points.ts.
    expect(after.tickets_handled).toBe(before.tickets_handled + 1);
    expect(after.success_count).toBe(before.success_count + 1);
    expect(after.failed_count).toBe(before.failed_count);
    expect(after.total_points_completed).toBe(before.total_points_completed + 2);
  });

  it("credits nothing when the handover is refused", async () => {
    const before = await perf();
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.set("sn_verified", "0");
    expect(await handoverToRmaAction(fd)).toMatchObject({ error: expect.any(String) });

    expect(await perf()).toEqual(before);
  });

  it("credits a claim exactly once even if handover is attempted twice", async () => {
    const before = await perf();
    const ticket = await makeTicket();
    expect(await handoverToRmaAction(validForm(ticket.id))).toMatchObject({ success: true });
    expect(await handoverToRmaAction(validForm(ticket.id))).toMatchObject({
      error: expect.any(String),
    });

    const after = await perf();
    expect(after.success_count).toBe(before.success_count + 1);
    expect(after.total_points_completed).toBe(before.total_points_completed + 2);
  });

  it("credits the assigned technician even when an Administrator does the handover", async () => {
    const before = await perf();
    const ticket = await makeTicket();
    session.userId = adminId;
    session.role = "Administrator";
    expect(await handoverToRmaAction(validForm(ticket.id))).toMatchObject({ success: true });
    session.userId = technicianId;
    session.role = "Technician";

    const after = await perf();
    expect(after.success_count).toBe(before.success_count + 1);
  });
});

describe("KPI parity — both exits from a claim pay the same", () => {
  /** The stored counters for the assigned technician, or zeros. */
  async function perf() {
    const row = await db.technicianPerformance.findUnique({
      where: { technician_id: technicianId },
      select: { tickets_handled: true, success_count: true, failed_count: true, total_points_completed: true },
    });
    return (
      row ?? { tickets_handled: 0, success_count: 0, failed_count: 0, total_points_completed: 0 }
    );
  }

  /** Difference in the counters caused by running `act`. */
  async function creditedBy(act: () => Promise<unknown>) {
    const before = await perf();
    await act();
    const after = await perf();
    return {
      tickets_handled: after.tickets_handled - before.tickets_handled,
      success_count: after.success_count - before.success_count,
      failed_count: after.failed_count - before.failed_count,
      total_points_completed:
        after.total_points_completed - before.total_points_completed,
    };
  }

  function ineligibleForm(ticketId: string) {
    const fd = new FormData();
    fd.append("ticketId", ticketId);
    fd.append("newStatus", "done");
    fd.append("reason", "Kerusakan akibat cairan, di luar garansi");
    return fd;
  }

  it("pays the handover, and that is the only thing that pays", async () => {
    const ticket = await makeTicket();
    const credited = await creditedBy(async () => {
      expect(await handoverToRmaAction(validForm(ticket.id))).toMatchObject({ success: true });
    });

    // warranty_claim is worth 2 -- see lib/points.ts.
    expect(credited).toEqual({
      tickets_handled: 1,
      success_count: 1,
      failed_count: 0,
      total_points_completed: 2,
    });
  });

  it("pays each of them exactly once across the ticket's whole life", async () => {
    // Handover, vendor decides, case closes, ticket returns to `done`.
    const ticket = await makeTicket();
    const total = await creditedBy(async () => {
      expect(await handoverToRmaAction(validForm(ticket.id))).toMatchObject({ success: true });

      const rmaCase = await db.rmaCase.findUnique({
        where: { ticket_id: ticket.id },
        select: { id: true },
      });

      session.userId = rmaUserId;
      session.role = "RMA";
      for (const to of ["verified", "submitted_to_vendor", "in_vendor_process"] as const) {
        const fd = new FormData();
        fd.append("rmaCaseId", rmaCase!.id);
        fd.append("toStatus", to);
        if (to === "submitted_to_vendor") {
          fd.append("vendor_name", `${RUN} Vendor Uji`);
          fd.append("vendor_rma_number", "V-001");
        }
        expect(await transitionRmaAction(fd), to).toMatchObject({ success: true });
      }
      for (const to of ["vendor_decided", "closed"] as const) {
        const fd = new FormData();
        fd.append("rmaCaseId", rmaCase!.id);
        fd.append("toStatus", to);
        if (to === "vendor_decided") fd.append("decision", "repaired");
        expect(await transitionRmaAction(fd), to).toMatchObject({ success: true });
      }

      session.userId = technicianId;
      session.role = "Technician";
    });

    // The closing `done` written by rma.ts must add nothing on top of the
    // handover credit.
    expect(total).toEqual({
      tickets_handled: 1,
      success_count: 1,
      failed_count: 0,
      total_points_completed: 2,
    });

    const after = await db.ticket.findUnique({
      where: { id: ticket.id },
      select: { status: true },
    });
    expect(after?.status).toBe("done");
  });
});

describe("handoverToRmaAction — notifications", () => {
  it("notifies every active RMA and Administrator user, and no one else", async () => {
    const inactive = await db.user.create({
      data: {
        name: `${RUN} rma-inactive`,
        email: `${RUN}.rma-inactive@test.local`,
        phone_number: "+628100000000",
        address: "Test",
        role: "RMA",
        password: "x",
        is_active: false,
      },
      select: { id: true },
    });

    const ticket = await makeTicket();
    expect(await handoverToRmaAction(validForm(ticket.id))).toMatchObject({ success: true });

    const notified = await db.notification.findMany({
      where: { ticket_id: ticket.id, type: "rma_update" },
      select: { user_id: true, message: true },
    });
    const notifiedIds = notified.map((n) => n.user_id);

    expect(notifiedIds).toContain(rmaUserId);
    expect(notifiedIds).toContain(adminId);
    expect(notifiedIds).not.toContain(inactive.id);
    expect(notifiedIds).not.toContain(technicianId);
    expect(notified[0].message).toContain(ticket.ticket_code);

    await db.notification.deleteMany({ where: { user_id: inactive.id } });
    await db.user.delete({ where: { id: inactive.id } });
  });

  it("writes no notification when the handover is refused", async () => {
    const ticket = await makeTicket();
    const fd = validForm(ticket.id);
    fd.set("sn_verified", "0");
    await handoverToRmaAction(fd);

    expect(await db.notification.count({ where: { ticket_id: ticket.id } })).toBe(0);
  });
});

describe("handoverToRmaAction — concurrent rma_code allocation", () => {
  it("gives two parallel handovers in the same store distinct codes", async () => {
    const a = await makeTicket();
    const b = await makeTicket();

    const [ra, rb] = await Promise.all([
      handoverToRmaAction(validForm(a.id)),
      handoverToRmaAction(validForm(b.id)),
    ]);

    expect(ra).toMatchObject({ success: true });
    expect(rb).toMatchObject({ success: true });

    const codes = await db.rmaCase.findMany({
      where: { ticket_id: { in: [a.id, b.id] } },
      select: { rma_code: true },
    });
    expect(codes).toHaveLength(2);
    expect(new Set(codes.map((c) => c.rma_code)).size).toBe(2);
    for (const c of codes) {
      expect(c.rma_code).toMatch(/^RMA-[A-Z0-9]+-\d{4}-\d{4}$/);
    }
  });

  it("gives four parallel handovers in the same store four distinct codes", async () => {
    const tickets = await Promise.all([makeTicket(), makeTicket(), makeTicket(), makeTicket()]);
    const results = await Promise.all(tickets.map((t) => handoverToRmaAction(validForm(t.id))));

    for (const r of results) expect(r).toMatchObject({ success: true });

    const codes = await db.rmaCase.findMany({
      where: { ticket_id: { in: tickets.map((t) => t.id) } },
      select: { rma_code: true },
    });
    expect(new Set(codes.map((c) => c.rma_code)).size).toBe(4);
  });
});

describe("transitionRmaAction — role guard", () => {
  it.each(["Technician", "Sales", "Customer"])("refuses role %s", async (role) => {
    const ticket = await makeTicket();
    await handoverToRmaAction(validForm(ticket.id));
    const rmaCase = await db.rmaCase.findUniqueOrThrow({
      where: { ticket_id: ticket.id },
      select: { id: true },
    });

    session.role = role;
    const result = await transitionRmaAction(transitionForm(rmaCase.id, "verified"));
    expect(result).toMatchObject({ error: expect.stringContaining("RMA") });

    const after = await db.rmaCase.findUnique({ where: { id: rmaCase.id }, select: { status: true } });
    expect(after?.status).toBe("pending_verification");
  });
});

describe("transitionRmaAction — rules", () => {
  async function freshCase() {
    const ticket = await makeTicket();
    await handoverToRmaAction(validForm(ticket.id));
    const rmaCase = await db.rmaCase.findUniqueOrThrow({
      where: { ticket_id: ticket.id },
      select: { id: true },
    });
    session.userId = rmaUserId;
    session.role = "RMA";
    return { ticketId: ticket.id, rmaCaseId: rmaCase.id };
  }

  it("refuses an illegal transition", async () => {
    const { rmaCaseId } = await freshCase();
    const result = await transitionRmaAction(transitionForm(rmaCaseId, "closed"));
    expect(result).toMatchObject({ error: expect.stringContaining("tidak diizinkan") });
  });

  it("refuses on_hold without a reason and records nothing", async () => {
    const { rmaCaseId } = await freshCase();
    const before = await db.rmaEvent.count({ where: { rma_case_id: rmaCaseId } });

    const result = await transitionRmaAction(transitionForm(rmaCaseId, "on_hold"));
    expect(result).toMatchObject({ error: expect.stringContaining("wajib diisi") });

    expect(await db.rmaEvent.count({ where: { rma_case_id: rmaCaseId } })).toBe(before);
  });

  it("refuses submission without a vendor name", async () => {
    const { rmaCaseId } = await freshCase();
    await driveTo(rmaCaseId, [["verified", {}]]);
    session.userId = rmaUserId;
    session.role = "RMA";

    const result = await transitionRmaAction(
      transitionForm(rmaCaseId, "submitted_to_vendor", {})
    );
    expect(result).toMatchObject({ error: expect.stringContaining("Nama vendor") });
  });

  // freshCase() builds a customer-owned unit. Since 2026-09-30 the supplier
  // claim number is only demanded of store stock, because a customer's own unit
  // is not claimed against the shop's supplier at all.
  it("accepts a customer's unit with only the vendor name", async () => {
    const { rmaCaseId } = await freshCase();
    await driveTo(rmaCaseId, [["verified", {}]]);
    session.userId = rmaUserId;
    session.role = "RMA";

    const result = await transitionRmaAction(
      transitionForm(rmaCaseId, "submitted_to_vendor", { vendor_name: ASUS })
    );
    expect(result).toMatchObject({ success: true });
  });

  it("refuses a `replaced` decision without a replacement serial number", async () => {
    const { rmaCaseId } = await freshCase();
    await driveTo(rmaCaseId, [
      ["verified", {}],
      ["submitted_to_vendor", { vendor_name: ASUS, vendor_rma_number: "V-1" }],
      ["in_vendor_process", {}],
    ]);
    session.userId = rmaUserId;
    session.role = "RMA";

    const result = await transitionRmaAction(
      transitionForm(rmaCaseId, "vendor_decided", { decision: "replaced" })
    );
    expect(result).toMatchObject({ error: expect.stringContaining("Serial number pengganti") });
  });

  it("stores vendor fields, clears a stale hold reason and writes an event per step", async () => {
    const { rmaCaseId } = await freshCase();
    await driveTo(rmaCaseId, [
      ["on_hold", { hold_reason_code: "missing_purchase_invoice" }],
      ["pending_verification", {}],
      ["verified", {}],
      ["submitted_to_vendor", { vendor_name: ASUS, vendor_rma_number: "V-77", shipping_tracking: "JNE-1" }],
    ]);

    const rmaCase = await db.rmaCase.findUniqueOrThrow({
      where: { id: rmaCaseId },
      select: {
        status: true,
        hold_reason: true,
        hold_reason_code: true,
        vendor_name: true,
        vendor_rma_number: true,
        shipping_tracking: true,
        submitted_at: true,
        handler_id: true,
        events: { select: { id: true } },
      },
    });
    expect(rmaCase.status).toBe("submitted_to_vendor");
    expect(rmaCase.hold_reason).toBeNull();
    // The category is cleared with the words — a stale "waiting for the
    // invoice" would otherwise keep asking the technician for one.
    expect(rmaCase.hold_reason_code).toBeNull();
    expect(rmaCase.vendor_name).toBe(ASUS);
    expect(rmaCase.vendor_rma_number).toBe("V-77");
    expect(rmaCase.shipping_tracking).toBe("JNE-1");
    expect(rmaCase.submitted_at).toBeInstanceOf(Date);
    expect(rmaCase.handler_id).toBe(rmaUserId);
    // 1 handover event + 4 transitions
    expect(rmaCase.events).toHaveLength(5);
  });
});

describe("transitionRmaAction — releasing the ticket", () => {
  it("hands the ticket back to `done` when the case closes", async () => {
    const ticket = await makeTicket();
    await handoverToRmaAction(validForm(ticket.id));
    const rmaCase = await db.rmaCase.findUniqueOrThrow({
      where: { ticket_id: ticket.id },
      select: { id: true },
    });

    await driveTo(rmaCase.id, [
      ["verified", {}],
      ["submitted_to_vendor", { vendor_name: ASUS, vendor_rma_number: "V-9" }],
      ["in_vendor_process", {}],
      ["vendor_decided", { decision: "replaced", replacement_sn: "SN-NEW-9" }],
      // "Unit Diterima & Tutup Case": one click from the decision.
      ["closed", {}],
    ]);

    const after = await db.ticket.findUnique({ where: { id: ticket.id }, select: { status: true } });
    expect(after?.status).toBe("done");

    const log = await db.ticketStatusLog.findFirst({
      where: { ticket_id: ticket.id, new_status: "done" },
      select: { old_status: true, reason: true },
    });
    expect(log?.old_status).toBe("rma_process");
    expect(log?.reason).toContain("closed");

    const closed = await db.rmaCase.findUniqueOrThrow({
      where: { id: rmaCase.id },
      select: { status: true, decision: true, replacement_sn: true, closed_at: true, unit_received_at: true },
    });
    expect(closed).toMatchObject({ status: "closed", decision: "replaced", replacement_sn: "SN-NEW-9" });
    expect(closed.closed_at).toBeInstanceOf(Date);
    // Finance measures time at the vendor up to the receipt, so the merged
    // step still stamps it.
    expect(closed.unit_received_at).toBeInstanceOf(Date);
  });

  it("records the decision straight from submission — Vendor Memproses is optional", async () => {
    const ticket = await makeTicket();
    await handoverToRmaAction(validForm(ticket.id));
    const rmaCase = await db.rmaCase.findUniqueOrThrow({ where: { ticket_id: ticket.id }, select: { id: true } });

    await driveTo(rmaCase.id, [
      ["verified", {}],
      ["submitted_to_vendor", { vendor_name: ASUS, vendor_rma_number: "V-10" }],
      ["vendor_decided", { decision: "repaired" }],
      ["closed", {}],
    ]);

    const closed = await db.rmaCase.findUniqueOrThrow({
      where: { id: rmaCase.id },
      select: { status: true, decision: true, submitted_at: true },
    });
    expect(closed).toMatchObject({ status: "closed", decision: "repaired" });
    expect(closed.submitted_at).toBeInstanceOf(Date);
  });

  it("hands the ticket back to `done` when the case is cancelled", async () => {
    const ticket = await makeTicket();
    await handoverToRmaAction(validForm(ticket.id));
    const rmaCase = await db.rmaCase.findUniqueOrThrow({
      where: { ticket_id: ticket.id },
      select: { id: true },
    });

    await driveTo(rmaCase.id, [["cancelled", { hold_reason: "Customer menarik klaim" }]]);

    const after = await db.ticket.findUnique({ where: { id: ticket.id }, select: { status: true } });
    expect(after?.status).toBe("done");
  });
});

describe("transitionRmaAction — a store-stock claim ends at the RMA desk", () => {
  /** Owner, 2026-11-21: the unit goes back to stock, there is no customer to hand it to. */
  async function stockCase() {
    const ticket = await makeTicket({ withInvoice: false });
    const fd = validForm(ticket.id);
    fd.set("unit_ownership", "store_stock");
    fd.set("stock_origin", "Gudang Nagoya rak B3");
    fd.delete("purchase_invoice_url");
    expect(await handoverToRmaAction(fd)).toMatchObject({ success: true });
    const rmaCase = await db.rmaCase.findUniqueOrThrow({ where: { ticket_id: ticket.id }, select: { id: true } });
    return { ticketId: ticket.id, caseId: rmaCase.id };
  }

  async function ticketAfter(ticketId: string) {
    const ticket = await db.ticket.findUniqueOrThrow({ where: { id: ticketId }, select: { status: true } });
    const logs = await db.ticketStatusLog.findMany({
      where: { ticket_id: ticketId, old_status: "rma_process" },
      select: { new_status: true },
    });
    return { status: ticket.status, released: logs.map((l) => l.new_status) };
  }

  it("goes straight to completed when the case closes — no pickup steps", async () => {
    const { ticketId, caseId } = await stockCase();
    await driveTo(caseId, [
      ["verified", { stock_transfer_number: "PM-21" }],
      ["submitted_to_vendor", { vendor_name: ASUS, vendor_rma_number: "SUP-21" }],
      ["vendor_decided", { decision: "replaced", replacement_sn: "SN-STOK-21" }],
      ["closed", {}],
    ]);
    expect(await ticketAfter(ticketId)).toEqual({ status: "completed", released: ["completed"] });
  });

  it("goes straight to completed when the desk finds it ineligible", async () => {
    const { ticketId, caseId } = await stockCase();
    session.userId = rmaUserId;
    session.role = "RMA";
    const reject = new FormData();
    reject.append("rmaCaseId", caseId);
    reject.append("toStatus", "ineligible");
    reject.append("ineligibility_reason", "Segel garansi rusak");
    reject.append("damage_files", new File(["jpg"], "segel.jpg", { type: "image/jpeg" }));
    expect(await transitionRmaAction(reject)).toMatchObject({ success: true });
    expect(await ticketAfter(ticketId)).toEqual({ status: "completed", released: ["completed"] });
  });

  it("goes straight to completed when the claim is cancelled", async () => {
    const { ticketId, caseId } = await stockCase();
    await driveTo(caseId, [["cancelled", { hold_reason: "Batal diklaim, unit dijual apa adanya" }]]);
    expect(await ticketAfter(ticketId)).toEqual({ status: "completed", released: ["completed"] });
  });
});

describe("transitionRmaAction — concurrency", () => {
  it("lets exactly one of two parallel identical transitions win", async () => {
    const ticket = await makeTicket();
    await handoverToRmaAction(validForm(ticket.id));
    const rmaCase = await db.rmaCase.findUniqueOrThrow({
      where: { ticket_id: ticket.id },
      select: { id: true },
    });

    session.userId = rmaUserId;
    session.role = "RMA";

    const [a, b] = await Promise.all([
      transitionRmaAction(transitionForm(rmaCase.id, "verified")),
      transitionRmaAction(transitionForm(rmaCase.id, "verified")),
    ]);

    const results = [a, b];
    const successes = results.filter((r) => "success" in r && r.success);
    const failures = results.filter((r) => "error" in r && r.error);

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ error: expect.stringContaining("diubah user lain") });

    // and only one transition event was recorded on top of the handover event
    const events = await db.rmaEvent.count({
      where: { rma_case_id: rmaCase.id, to_status: "verified" },
    });
    expect(events).toBe(1);
  });

  it("lets exactly one of two parallel conflicting transitions win", async () => {
    const ticket = await makeTicket();
    await handoverToRmaAction(validForm(ticket.id));
    const rmaCase = await db.rmaCase.findUniqueOrThrow({
      where: { ticket_id: ticket.id },
      select: { id: true },
    });

    session.userId = rmaUserId;
    session.role = "RMA";

    const [a, b] = await Promise.all([
      transitionRmaAction(transitionForm(rmaCase.id, "verified")),
      transitionRmaAction(transitionForm(rmaCase.id, "on_hold", { hold_reason_code: "missing_damage_photo" })),
    ]);

    const successes = [a, b].filter((r) => "success" in r && r.success);
    expect(successes).toHaveLength(1);

    const final = await db.rmaCase.findUniqueOrThrow({
      where: { id: rmaCase.id },
      select: { status: true },
    });
    expect(["verified", "on_hold"]).toContain(final.status);
  });
});

describe("submitHoldEvidenceAction — the technician answers a hold", () => {
  /** Opens a case and holds it for a reason that asks the technician for something. */
  async function heldCase(code = "missing_damage_video") {
    const ticket = await makeTicket();
    session.userId = technicianId;
    session.role = "Technician";
    expect(await handoverToRmaAction(validForm(ticket.id))).toMatchObject({ success: true });

    const rmaCase = await db.rmaCase.findUniqueOrThrow({
      where: { ticket_id: ticket.id },
      select: { id: true },
    });

    session.userId = rmaUserId;
    session.role = "RMA";
    const hold = new FormData();
    hold.append("rmaCaseId", rmaCase.id);
    hold.append("toStatus", "on_hold");
    hold.append("hold_reason_code", code);
    expect(await transitionRmaAction(hold)).toMatchObject({ success: true });

    return { ticketId: ticket.id, caseId: rmaCase.id };
  }

  function evidenceForm(ticketId: string, files: File[]) {
    const fd = new FormData();
    fd.append("ticket_id", ticketId);
    files.forEach((f) => fd.append("evidence_files", f));
    return fd;
  }

  const video = () => new File(["mp4"], "rusak.mp4", { type: "video/mp4" });
  const photo = () => new File(["jpg"], "rusak.jpg", { type: "image/jpeg" });

  it("stores the category the desk chose", async () => {
    const { caseId } = await heldCase("missing_damage_video");
    const c = await db.rmaCase.findUniqueOrThrow({
      where: { id: caseId },
      select: { status: true, hold_reason_code: true },
    });
    expect(c.status).toBe("on_hold");
    expect(c.hold_reason_code).toBe("missing_damage_video");
  });

  it("accepts the thing that was asked for, and tells the desk", async () => {
    const { ticketId } = await heldCase("missing_damage_video");
    session.userId = technicianId;
    session.role = "Technician";

    expect(await submitHoldEvidenceAction(evidenceForm(ticketId, [video()]))).toMatchObject({
      success: true,
      count: 1,
    });

    const attachments = await db.ticketAttachment.findMany({
      where: { ticket_id: ticketId },
      select: { file_type: true },
    });
    expect(attachments.some((a) => a.file_type === "video")).toBe(true);

    const notified = await db.notification.findMany({
      where: { ticket_id: ticketId, user_id: rmaUserId, type: "rma_update" },
      select: { message: true },
    });
    expect(notified.length).toBeGreaterThan(0);
  });

  it("leaves the case held — releasing it is the desk's decision", async () => {
    const { ticketId, caseId } = await heldCase("missing_damage_video");
    session.userId = technicianId;
    session.role = "Technician";
    await submitHoldEvidenceAction(evidenceForm(ticketId, [video()]));

    const c = await db.rmaCase.findUniqueOrThrow({
      where: { id: caseId },
      select: { status: true },
    });
    expect(c.status).toBe("on_hold");
  });

  it("records an event, so the answer is visible in the case history", async () => {
    const { ticketId, caseId } = await heldCase("missing_damage_video");
    session.userId = technicianId;
    session.role = "Technician";
    await submitHoldEvidenceAction(evidenceForm(ticketId, [video()]));

    const events = await db.rmaEvent.findMany({
      where: { rma_case_id: caseId },
      select: { note: true, to_status: true },
    });
    expect(events.some((e) => (e.note ?? "").includes("Teknisi mengirim"))).toBe(true);
  });

  it("refuses a photo when the desk asked for a video", async () => {
    // Sending the wrong kind leaves the case held for the very same reason.
    const { ticketId } = await heldCase("missing_damage_video");
    session.userId = technicianId;
    session.role = "Technician";

    expect(await submitHoldEvidenceAction(evidenceForm(ticketId, [photo()]))).toMatchObject({
      error: expect.stringContaining("video"),
    });
  });

  it("accepts a photo when the desk asked for a photo", async () => {
    const { ticketId } = await heldCase("missing_damage_photo");
    session.userId = technicianId;
    session.role = "Technician";
    expect(await submitHoldEvidenceAction(evidenceForm(ticketId, [photo()]))).toMatchObject({
      success: true,
    });
  });

  it("refuses an empty submission", async () => {
    const { ticketId } = await heldCase();
    session.userId = technicianId;
    session.role = "Technician";
    expect(await submitHoldEvidenceAction(evidenceForm(ticketId, []))).toMatchObject({
      error: expect.stringContaining("Minimal satu berkas"),
    });
  });

  it("refuses a technician who has nothing to do with the ticket", async () => {
    const { ticketId } = await heldCase();
    const stranger = await db.user.create({
      data: {
        name: `${RUN} stranger-hold`,
        email: `${RUN}.stranger-hold@test.local`,
        phone_number: "+628100000000",
        address: "Test",
        role: "Technician",
        password: "x",
      },
      select: { id: true },
    });
    session.userId = stranger.id;
    session.role = "Technician";

    expect(await submitHoldEvidenceAction(evidenceForm(ticketId, [video()]))).toMatchObject({
      error: expect.stringContaining("Hanya teknisi"),
    });
  });

  it("refuses when the case is not held at all", async () => {
    const ticket = await makeTicket();
    session.userId = technicianId;
    session.role = "Technician";
    await handoverToRmaAction(validForm(ticket.id));

    expect(await submitHoldEvidenceAction(evidenceForm(ticket.id, [video()]))).toMatchObject({
      error: expect.stringContaining("sedang tidak ditahan"),
    });
  });

  it("refuses when the hold was 'other' — nothing was asked of the technician", async () => {
    const ticket = await makeTicket();
    session.userId = technicianId;
    session.role = "Technician";
    await handoverToRmaAction(validForm(ticket.id));
    const rmaCase = await db.rmaCase.findUniqueOrThrow({
      where: { ticket_id: ticket.id },
      select: { id: true },
    });

    session.userId = rmaUserId;
    session.role = "RMA";
    const hold = new FormData();
    hold.append("rmaCaseId", rmaCase.id);
    hold.append("toStatus", "on_hold");
    hold.append("hold_reason_code", "other");
    hold.append("hold_reason", "Unit tertukar dengan tiket lain");
    expect(await transitionRmaAction(hold)).toMatchObject({ success: true });

    session.userId = technicianId;
    session.role = "Technician";
    expect(await submitHoldEvidenceAction(evidenceForm(ticket.id, [video()]))).toMatchObject({
      error: expect.stringContaining("Tidak ada bukti yang diminta"),
    });
  });

  it("refuses a hold category that is not one of ours", async () => {
    const ticket = await makeTicket();
    session.userId = technicianId;
    session.role = "Technician";
    await handoverToRmaAction(validForm(ticket.id));
    const rmaCase = await db.rmaCase.findUniqueOrThrow({
      where: { ticket_id: ticket.id },
      select: { id: true },
    });

    session.userId = rmaUserId;
    session.role = "RMA";
    const hold = new FormData();
    hold.append("rmaCaseId", rmaCase.id);
    hold.append("toStatus", "on_hold");
    hold.append("hold_reason_code", "missing_everything");
    expect(await transitionRmaAction(hold)).toMatchObject({
      error: expect.stringContaining("tidak dikenal"),
    });
  });
});

describe("alur klaim lengkap — dari serah terima sampai case ditutup", () => {
  /**
   * One claim walked end to end through the real actions, including the hold
   * the desk puts on it and the evidence the technician sends back.
   *
   * The pieces are covered individually above. What this pins is the chain:
   * every step is driven by the action a real portal calls, in the order a
   * real claim takes, and the things that must hold across the whole run —
   * the technician is paid once, the ticket is released exactly when the case
   * ends, and every stage leaves a trace — are asserted at the end rather than
   * per step.
   */
  it("jalur normal: serah → ditahan → bukti dikirim → vendor → unit kembali → ditutup", async () => {
    const ticket = await makeTicket();

    // ── 1. Technician hands the unit over ──
    session.userId = technicianId;
    session.role = "Technician";
    const handover = await handoverToRmaAction(validForm(ticket.id));
    expect(handover, "serah terima").toMatchObject({ success: true });
    const caseId = (handover as { rmaCaseId: string }).rmaCaseId;

    const afterHandover = await db.ticket.findUniqueOrThrow({
      where: { id: ticket.id },
      select: { status: true },
    });
    expect(afterHandover.status, "tiket pindah ke RMA").toBe("rma_process");

    const paidAfterHandover = await db.technicianPerformance.findUniqueOrThrow({
      where: { technician_id: technicianId },
      select: { total_points_completed: true, success_count: true },
    });

    // ── 2. The desk holds it: the damage video was never sent ──
    session.userId = rmaUserId;
    session.role = "RMA";
    expect(
      await transitionRmaAction(
        transitionForm(caseId, "on_hold", { hold_reason_code: "missing_damage_video" }),
      ),
      "ditahan karena video kurang",
    ).toMatchObject({ success: true });

    // The technician is told what is wanted, by name — not "verified → on_hold".
    const asked = await db.notification.findMany({
      where: { ticket_id: ticket.id, user_id: technicianId, type: "rma_update" },
      select: { message: true },
      orderBy: { created_at: "desc" },
      take: 1,
    });
    expect(asked[0]?.message ?? "", "notifikasi menyebut yang diminta").toContain("video");

    // ── 3. The technician sends the video from their own ticket page ──
    session.userId = technicianId;
    session.role = "Technician";
    const evidence = new FormData();
    evidence.append("ticket_id", ticket.id);
    evidence.append("evidence_files", new File(["mp4"], "kerusakan.mp4", { type: "video/mp4" }));
    expect(await submitHoldEvidenceAction(evidence), "kirim bukti").toMatchObject({ success: true });

    const stillHeld = await db.rmaCase.findUniqueOrThrow({
      where: { id: caseId },
      select: { status: true },
    });
    expect(stillHeld.status, "mengirim bukti tidak melepas penahanan").toBe("on_hold");

    // ── 4. The desk is satisfied and carries it through to the vendor ──
    await driveTo(caseId, [
      ["pending_verification", {}],
      ["verified", {}],
      ["submitted_to_vendor", { vendor_name: `${ASUS} Service Center` }],
      ["in_vendor_process", {}],
      ["vendor_decided", { decision: "replaced", replacement_sn: "SN-PENGGANTI-1" }],
      ["closed", {}],
    ]);

    // ── What must hold across the whole run ──
    const finalCase = await db.rmaCase.findUniqueOrThrow({
      where: { id: caseId },
      select: {
        status: true,
        decision: true,
        replacement_sn: true,
        hold_reason_code: true,
        vendor_name: true,
        events: { select: { to_status: true, note: true } },
      },
    });
    expect(finalCase.status).toBe("closed");
    expect(finalCase.decision).toBe("replaced");
    expect(finalCase.replacement_sn).toBe("SN-PENGGANTI-1");
    // Leaving on_hold clears the category, so nothing keeps asking the
    // technician for a video that already arrived.
    expect(finalCase.hold_reason_code, "kategori ditahan dibersihkan").toBeNull();

    const finalTicket = await db.ticket.findUniqueOrThrow({
      where: { id: ticket.id },
      select: { status: true },
    });
    expect(finalTicket.status, "tiket dilepas untuk diserahkan ke customer").toBe("done");

    // Paid once, at the handover. Everything after it — the hold, the vendor,
    // the closing `done` — credits nothing.
    const paidAtEnd = await db.technicianPerformance.findUniqueOrThrow({
      where: { technician_id: technicianId },
      select: { total_points_completed: true, success_count: true },
    });
    expect(
      paidAtEnd.total_points_completed,
      "poin tidak bertambah setelah serah terima",
    ).toBe(paidAfterHandover.total_points_completed);
    expect(paidAtEnd.success_count).toBe(paidAfterHandover.success_count);

    // The evidence the technician sent is on the ticket, and the answer is in
    // the case history.
    const attachments = await db.ticketAttachment.findMany({
      where: { ticket_id: ticket.id },
      select: { file_type: true },
    });
    expect(attachments.some((a) => a.file_type === "video"), "video tersimpan").toBe(true);
    expect(
      finalCase.events.some((e) => (e.note ?? "").includes("Teknisi mengirim")),
      "jawaban teknisi tercatat di riwayat case",
    ).toBe(true);
  });

  it("jalur tidak layak: desk menolak klaim, tiket tetap dilepas, poin tetap sekali", async () => {
    const ticket = await makeTicket();
    session.userId = technicianId;
    session.role = "Technician";
    const handover = await handoverToRmaAction(validForm(ticket.id));
    expect(handover).toMatchObject({ success: true });
    const caseId = (handover as { rmaCaseId: string }).rmaCaseId;

    const paidAfterHandover = await db.technicianPerformance.findUniqueOrThrow({
      where: { technician_id: technicianId },
      select: { total_points_completed: true, failed_count: true },
    });

    session.userId = rmaUserId;
    session.role = "RMA";
    const reject = new FormData();
    reject.append("rmaCaseId", caseId);
    reject.append("toStatus", "ineligible");
    reject.append("ineligibility_reason", "Kerusakan akibat cairan, di luar cakupan garansi");
    reject.append("damage_files", new File(["jpg"], "cairan.jpg", { type: "image/jpeg" }));
    expect(await transitionRmaAction(reject)).toMatchObject({ success: true });

    const finalTicket = await db.ticket.findUniqueOrThrow({
      where: { id: ticket.id },
      select: { status: true, warranty_detail: { select: { claim_eligible: true } } },
    });
    expect(finalTicket.status, "tiket dilepas supaya unit bisa dikembalikan").toBe("done");
    expect(finalTicket.warranty_detail?.claim_eligible, "ditandai tidak layak").toBe(false);

    const paidAtEnd = await db.technicianPerformance.findUniqueOrThrow({
      where: { technician_id: technicianId },
      select: { total_points_completed: true, failed_count: true },
    });
    // Turning a claim down is not the technician's failure — they examined and
    // documented it correctly. Not a point more, not a failure either.
    expect(paidAtEnd.total_points_completed).toBe(paidAfterHandover.total_points_completed);
    expect(paidAtEnd.failed_count, "bukan failed_count").toBe(paidAfterHandover.failed_count);
  });
});

describe("transitionRmaAction — the claim vendor comes from the vendor list", () => {
  async function verifiedCase() {
    const ticket = await makeTicket();
    await handoverToRmaAction(validForm(ticket.id));
    const { id } = await db.rmaCase.findUniqueOrThrow({ where: { ticket_id: ticket.id }, select: { id: true } });
    await driveTo(id, [["verified", {}]]);
    session.userId = rmaUserId;
    session.role = "RMA";
    return id;
  }
  const vendorRow = (name: string) =>
    db.vendor.findMany({ where: { name }, select: { id: true, name: true, handles_claims: true, supplies_parts: true } });

  it("picked from the list: the case points at the vendor and keeps its name", async () => {
    const vendor = await db.vendor.create({ data: { name: `${RUN} Synnex`, handles_claims: true } });
    const caseId = await verifiedCase();
    // The name sent beside the id is ignored: the list's spelling wins.
    const r = await transitionRmaAction(
      transitionForm(caseId, "submitted_to_vendor", { vendor_id: vendor.id, vendor_name: "whatever" })
    );
    expect(r).toMatchObject({ success: true });
    expect(await db.rmaCase.findUniqueOrThrow({ where: { id: caseId }, select: { vendor_id: true, vendor_name: true } })).toEqual({
      vendor_id: vendor.id,
      vendor_name: `${RUN} Synnex`,
    });
  });

  it("a typed new name joins the list as a claim vendor", async () => {
    const caseId = await verifiedCase();
    const name = `${RUN} Datascrip`;
    expect(await transitionRmaAction(transitionForm(caseId, "submitted_to_vendor", { vendor_name: `  ${name}  ` }))).toMatchObject({
      success: true,
    });
    const rows = await vendorRow(name);
    expect(rows).toEqual([expect.objectContaining({ name, handles_claims: true, supplies_parts: false })]);
    expect((await db.rmaCase.findUniqueOrThrow({ where: { id: caseId } })).vendor_id).toBe(rows[0].id);
  });

  it("a typed name in another case lands on the vendor already listed, which learns it takes claims", async () => {
    const supplier = await db.vendor.create({ data: { name: `${RUN} Metrodata`, supplies_parts: true } });
    const caseId = await verifiedCase();
    const typed = `${RUN} METRODATA`.toUpperCase();
    expect(await transitionRmaAction(transitionForm(caseId, "submitted_to_vendor", { vendor_name: typed }))).toMatchObject({
      success: true,
    });
    expect(await db.vendor.count({ where: { name: { startsWith: `${RUN} Metrodata` } } })).toBe(1);
    expect(await db.vendor.findUniqueOrThrow({ where: { id: supplier.id } })).toMatchObject({
      handles_claims: true,
      supplies_parts: true,
    });
    expect(await db.rmaCase.findUniqueOrThrow({ where: { id: caseId }, select: { vendor_id: true, vendor_name: true } })).toEqual({
      vendor_id: supplier.id,
      vendor_name: `${RUN} Metrodata`,
    });
  });

  it("refuses a deactivated vendor, typed or picked, and one that does not take claims", async () => {
    const closed = await db.vendor.create({ data: { name: `${RUN} Tutup`, handles_claims: true, is_active: false } });
    const partsOnly = await db.vendor.create({ data: { name: `${RUN} Hanya Part`, supplies_parts: true } });
    const caseId = await verifiedCase();
    for (const extra of [{ vendor_id: closed.id }, { vendor_name: `${RUN} tutup` }] as Record<string, string>[]) {
      expect(await transitionRmaAction(transitionForm(caseId, "submitted_to_vendor", extra))).toMatchObject({
        error: expect.stringContaining("nonaktif"),
      });
    }
    expect(await transitionRmaAction(transitionForm(caseId, "submitted_to_vendor", { vendor_id: partsOnly.id }))).toMatchObject({
      error: expect.stringContaining("klaim garansi"),
    });
    expect((await db.rmaCase.findUniqueOrThrow({ where: { id: caseId } })).status).toBe("verified");
  });

  it("adds nothing to the list when the move itself is refused", async () => {
    const ticket = await makeTicket();
    await handoverToRmaAction(validForm(ticket.id));
    const { id } = await db.rmaCase.findUniqueOrThrow({ where: { ticket_id: ticket.id }, select: { id: true } });
    session.userId = rmaUserId;
    session.role = "RMA";
    // Straight from pending verification to the vendor is not a legal move.
    const name = `${RUN} Tidak Jadi`;
    expect(await transitionRmaAction(transitionForm(id, "submitted_to_vendor", { vendor_name: name }))).toMatchObject({
      error: expect.any(String),
    });
    expect(await vendorRow(name)).toEqual([]);
  });

  it("still requires a vendor", async () => {
    const caseId = await verifiedCase();
    expect(await transitionRmaAction(transitionForm(caseId, "submitted_to_vendor", {}))).toMatchObject({
      error: expect.stringContaining("Nama vendor"),
    });
  });
});

describe("transitionRmaAction — a store-stock unit's purchase invoice, attached by the desk", () => {
  /** A store-stock claim handed over with no invoice, as the technician no longer attaches one. */
  async function stockCase() {
    const ticket = await makeTicket({ withInvoice: false });
    const fd = validForm(ticket.id);
    fd.set("unit_ownership", "store_stock");
    fd.set("stock_origin", "Gudang Nagoya rak B3");
    fd.delete("purchase_invoice_url");
    expect(await handoverToRmaAction(fd)).toMatchObject({ success: true });
    const rmaCase = await db.rmaCase.findUniqueOrThrow({ where: { ticket_id: ticket.id }, select: { id: true } });
    session.userId = rmaUserId;
    session.role = "RMA";
    return { ticketId: ticket.id, caseId: rmaCase.id };
  }
  const invoicePdf = () => new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "nota.pdf", { type: "application/pdf" });

  it("verifies without an invoice — optional since 2026-11-18 — and records nothing", async () => {
    const { ticketId, caseId } = await stockCase();
    expect(await transitionRmaAction(transitionForm(caseId, "verified", { stock_transfer_number: "PM-1" }))).toMatchObject({
      success: true,
    });
    const saved = await db.rmaCase.findUniqueOrThrow({ where: { id: caseId }, select: { status: true, purchase_invoice_url: true } });
    expect(saved).toEqual({ status: "verified", purchase_invoice_url: null });
    expect(await db.ticketAttachment.count({ where: { ticket_id: ticketId, kind: "invoice" } })).toBe(0);
  });

  it("records an invoice when one is uploaded, on the case and the ticket", async () => {
    const { ticketId, caseId } = await stockCase();
    const fd = transitionForm(caseId, "verified", { stock_transfer_number: "PM-1" });
    fd.append("stock_invoice_files", invoicePdf());
    expect(await transitionRmaAction(fd)).toMatchObject({ success: true });
    const saved = await db.rmaCase.findUniqueOrThrow({ where: { id: caseId }, select: { status: true, purchase_invoice_url: true } });
    expect(saved).toEqual({ status: "verified", purchase_invoice_url: "https://r2.test/uploaded-invoice.pdf" });
    expect(
      await db.ticketAttachment.count({ where: { ticket_id: ticketId, file_url: "https://r2.test/uploaded-invoice.pdf", kind: "invoice" } }),
    ).toBe(1);
  });

  it("does not ask for it on a customer's unit", async () => {
    const ticket = await makeTicket();
    expect(await handoverToRmaAction(validForm(ticket.id))).toMatchObject({ success: true });
    const { id } = await db.rmaCase.findUniqueOrThrow({ where: { ticket_id: ticket.id }, select: { id: true } });
    session.userId = rmaUserId;
    session.role = "RMA";
    expect(await transitionRmaAction(transitionForm(id, "verified"))).toMatchObject({ success: true });
  });

  it("refuses a file that is not a photo or a PDF", async () => {
    const { caseId } = await stockCase();
    const fd = transitionForm(caseId, "verified", { stock_transfer_number: "PM-1" });
    fd.append("stock_invoice_files", new File([new Uint8Array([1])], "nota.mp4", { type: "video/mp4" }));
    expect(await transitionRmaAction(fd)).toMatchObject({ error: expect.stringContaining("foto atau PDF") });
  });
});

describe("changeRmaOwnershipAction — Klaim User ⇄ Klaim Toko by the desk", () => {
  async function customerCase() {
    const ticket = await makeTicket();
    expect(await handoverToRmaAction(validForm(ticket.id))).toMatchObject({ success: true });
    return db.rmaCase.findUniqueOrThrow({ where: { ticket_id: ticket.id }, select: { id: true, ticket_id: true } });
  }
  const form = (caseId: string, extra: Record<string, string>) => {
    const fd = new FormData();
    fd.set("rma_case_id", caseId);
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    return fd;
  };
  const as = (userId: string, role: string) => {
    session.userId = userId;
    session.role = role;
  };
  const mkUser = async (tag: string, role: "StoreSupervisor" | "StockAdmin") =>
    (
      await db.user.create({
        data: { name: `${RUN} ${tag}`, email: `${RUN}.${tag}@test.local`, phone_number: "+628100000001", address: "Test", role, password: "x" },
        select: { id: true },
      })
    ).id;

  it("switches with a reason only, tells kepala toko, and the desk does not wait for stock data", async () => {
    const supervisorId = await mkUser("spv", "StoreSupervisor");
    await db.storeSupervisorAssignment.create({ data: { user_id: supervisorId, store_id: storeId } });
    const stockAdminId = await mkUser("stok", "StockAdmin");
    const c = await customerCase();
    as(rmaUserId, "RMA");

    expect(await changeRmaOwnershipAction(form(c.id, { unit_ownership: "store_stock", reason: "Ditukar stok, distri setuju" }))).toMatchObject({
      success: true,
    });
    expect(
      await db.rmaCase.findUniqueOrThrow({ where: { id: c.id }, select: { unit_ownership: true, stock_origin: true, status: true } }),
    ).toEqual({ unit_ownership: "store_stock", stock_origin: null, status: "pending_verification" });
    const event = await db.rmaEvent.findFirstOrThrow({ where: { rma_case_id: c.id, note: { startsWith: "Kepemilikan diubah" } } });
    expect(event).toMatchObject({ from_status: "pending_verification", to_status: "pending_verification", actor_id: rmaUserId });
    expect(await db.notification.count({ where: { user_id: supervisorId, ticket_id: c.ticket_id } })).toBe(1);
    // Admin Stok is no longer asked (owner, 2026-11-25): RMA fills the stock data.
    expect(await db.notification.count({ where: { user_id: stockAdminId, ticket_id: c.ticket_id } })).toBe(0);

    // Store stock now, yet verifying asks no transfer number: it is filled from the case page later.
    expect(await transitionRmaAction(transitionForm(c.id, "verified", {}))).toMatchObject({ success: true });
  });

  it("lets RMA fill the stock data, and not Admin Stok", async () => {
    const stockAdminId = await mkUser("stok2", "StockAdmin");
    const c = await customerCase();
    as(rmaUserId, "RMA");
    await changeRmaOwnershipAction(form(c.id, { unit_ownership: "store_stock", reason: "tukar" }));
    const data = { stock_origin: "Toko Nagoya Hill", stock_transfer_number: "PM-25" };

    as(stockAdminId, "StockAdmin");
    expect(await fillClaimStockDataAction(form(c.id, data))).toHaveProperty("error");
    as(rmaUserId, "RMA");
    expect(await fillClaimStockDataAction(form(c.id, data))).toMatchObject({ success: true });
    expect(
      await db.rmaCase.findUniqueOrThrow({ where: { id: c.id }, select: { stock_origin: true, stock_transfer_number: true } }),
    ).toEqual({ stock_origin: "Toko Nagoya Hill", stock_transfer_number: "PM-25" });
    expect(await db.rmaEvent.count({ where: { rma_case_id: c.id, note: { startsWith: "Data stok diisi:" } } })).toBe(1);
    // A correction is recorded as one.
    expect(await fillClaimStockDataAction(form(c.id, { ...data, stock_transfer_number: "PM-26" }))).toMatchObject({ success: true });
    expect(await db.rmaEvent.count({ where: { rma_case_id: c.id, note: { startsWith: "Data stok dikoreksi:" } } })).toBe(1);
  });

  it("keeps a keterangan that RMA can change at any stage, without a stage event", async () => {
    const stockAdminId = await mkUser("stok3", "StockAdmin");
    const c = await customerCase();
    const events = await db.rmaEvent.count({ where: { rma_case_id: c.id } });

    as(stockAdminId, "StockAdmin");
    expect(await updateRmaDeskNoteAction(form(c.id, { desk_note: "x" }))).toHaveProperty("error");

    as(rmaUserId, "RMA");
    expect(await updateRmaDeskNoteAction(form(c.id, { desk_note: "  Baut kurang\nsedang dicari  " }))).toMatchObject({ success: true });
    const saved = await db.rmaCase.findUniqueOrThrow({ where: { id: c.id }, select: { desk_note: true, desk_note_by_name: true, desk_note_at: true } });
    expect(saved).toMatchObject({ desk_note: "Baut kurang\nsedang dicari", desk_note_by_name: "Test User" });
    expect(saved.desk_note_at).toBeInstanceOf(Date);
    expect(await db.rmaEvent.count({ where: { rma_case_id: c.id } })).toBe(events);

    // A closed case still takes a note.
    await db.rmaCase.update({ where: { id: c.id }, data: { status: "closed" } });
    expect(await updateRmaDeskNoteAction(form(c.id, { desk_note: "Unit sudah diambil" }))).toMatchObject({ success: true });
    // Emptied = cleared, with its author and time.
    expect(await updateRmaDeskNoteAction(form(c.id, { desk_note: "  " }))).toMatchObject({ success: true });
    expect(
      await db.rmaCase.findUniqueOrThrow({ where: { id: c.id }, select: { desk_note: true, desk_note_by_name: true, desk_note_at: true } }),
    ).toEqual({ desk_note: null, desk_note_by_name: null, desk_note_at: null });
  });

  it("is not filled this way on a claim opened as store stock", async () => {
    const ticket = await makeTicket({ withInvoice: false });
    const fd = validForm(ticket.id);
    fd.set("unit_ownership", "store_stock");
    fd.set("stock_origin", "Gudang");
    fd.delete("purchase_invoice_url");
    expect(await handoverToRmaAction(fd)).toMatchObject({ success: true });
    const c = await db.rmaCase.findUniqueOrThrow({ where: { ticket_id: ticket.id }, select: { id: true } });
    as(rmaUserId, "RMA");
    expect(await fillClaimStockDataAction(form(c.id, { stock_origin: "X", stock_transfer_number: "Y" }))).toHaveProperty("error");
    // …and the desk is still asked for the transfer number there.
    expect(await transitionRmaAction(transitionForm(c.id, "verified", {}))).toHaveProperty("error");
  });

  it("switching back clears the stock data and keeps it in the note", async () => {
    const c = await customerCase();
    as(rmaUserId, "RMA");
    await changeRmaOwnershipAction(form(c.id, { unit_ownership: "store_stock", reason: "tukar" }));
    await fillClaimStockDataAction(form(c.id, { stock_origin: "Gudang", stock_transfer_number: "PM-7" }));
    expect(await changeRmaOwnershipAction(form(c.id, { unit_ownership: "customer", reason: "Salah input" }))).toMatchObject({ success: true });
    expect(
      await db.rmaCase.findUniqueOrThrow({ where: { id: c.id }, select: { unit_ownership: true, stock_origin: true, stock_transfer_number: true } }),
    ).toEqual({ unit_ownership: "customer", stock_origin: null, stock_transfer_number: null });
    const back = await db.rmaEvent.findFirstOrThrow({ where: { rma_case_id: c.id, note: { contains: "Klaim Toko → Klaim User" } } });
    expect(back.note).toContain("nomor pemindahan PM-7");
  });

  it("is RMA's and Admin's, needs a reason, and stops once the case has ended", async () => {
    const c = await customerCase();
    as(technicianId, "Technician");
    expect(await changeRmaOwnershipAction(form(c.id, { unit_ownership: "store_stock", reason: "x" }))).toHaveProperty("error");
    // Admin may (owner, 2026-11-25): there and back.
    as(adminId, "Administrator");
    expect(await changeRmaOwnershipAction(form(c.id, { unit_ownership: "store_stock", reason: "tukar" }))).toMatchObject({ success: true });
    expect(await changeRmaOwnershipAction(form(c.id, { unit_ownership: "customer", reason: "batal" }))).toMatchObject({ success: true });
    as(rmaUserId, "RMA");
    expect(await changeRmaOwnershipAction(form(c.id, { unit_ownership: "store_stock", reason: " " }))).toHaveProperty("error");
    await driveTo(c.id, [["cancelled", { hold_reason: "Batal" }]]);
    as(rmaUserId, "RMA");
    expect(await changeRmaOwnershipAction(form(c.id, { unit_ownership: "store_stock", reason: "tukar" }))).toHaveProperty("error");
    expect((await db.rmaCase.findUniqueOrThrow({ where: { id: c.id }, select: { unit_ownership: true } })).unit_ownership).toBe("customer");
  });
});

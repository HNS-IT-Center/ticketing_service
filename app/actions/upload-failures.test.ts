/**
 * What Sales, administrators and technicians read when a photo upload on a
 * ticket fails: the delivery proof, the First Build photo and a revision. They
 * used to read the database's or the storage client's own words, and nothing
 * reached the server log.
 *
 * Runs against the local database; fixtures are removed in afterAll.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));
vi.mock("@/lib/email", () => ({ sendTicketStatusEmail: vi.fn(async () => undefined), EMAIL_MILESTONES: [] }));
vi.mock("@/lib/r2", () => ({
  uploadToR2: vi.fn(async () => "https://r2.test/foto.jpg"),
  deleteFromStorage: vi.fn(async () => undefined),
  getExt: () => "jpg",
  getFileType: vi.fn(() => "image"),
}));
const session = { userId: "", role: "Administrator", name: "Test Admin" };
vi.mock("@/lib/session", () => ({
  requireSession: async () => session,
  getSession: async () => session,
  requireRole: async () => session,
}));

const { db } = await import("@/lib/db");
const { uploadToR2, getFileType, deleteFromStorage } = await import("@/lib/r2");
const { uploadDeliveryProofAction } = await import("./delivery");
const { uploadFirstBuildAction, uploadRevisionBuildAction } = await import("./sales");
const { checkFirstMessage } = await import("@/lib/action-failure");
const { storageFailedMessage } = await import("@/lib/upload-limit");
const { proofsOf } = await import("@/components/tickets/proof");

const RUN = `upfail_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
let ticketId = "";

function form(extra: Record<string, string> = {}) {
  const fd = new FormData();
  fd.set("ticketId", ticketId);
  fd.set("file", new File(["x"], "foto.jpg", { type: "image/jpeg" }));
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  return fd;
}

/** Runs the action with the log captured: what it answered, and what it logged. */
async function failing(run: () => Promise<unknown>) {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const result = await run();
    return { result, logged: log.mock.calls.flat().map(String).join(" ") };
  } finally {
    log.mockRestore();
  }
}

beforeAll(async () => {
  const user = await db.user.create({
    data: { name: `${RUN} admin`, email: `${RUN}@test.local`, phone_number: "+628100000011", address: "Test", role: "Administrator", password: "x" },
    select: { id: true },
  });
  session.userId = user.id;
  const ticket = await db.ticket.create({
    data: { ticket_code: RUN, ticket_type: "pc_build", device_type: "PC_Gaming", status: "done", pickup_method: "courier" },
    select: { id: true },
  });
  ticketId = ticket.id;
});

afterAll(async () => {
  await db.notification.deleteMany({ where: { ticket_id: ticketId } });
  await db.ticketStatusLog.deleteMany({ where: { ticket_id: ticketId } });
  await db.ticketAttachment.deleteMany({ where: { ticket_id: ticketId } });
  await db.ticketPcBuildDetail.deleteMany({ where: { ticket_id: ticketId } });
  await db.ticket.deleteMany({ where: { id: ticketId } });
  await db.user.deleteMany({ where: { id: session.userId } });
  await db.$disconnect();
});

describe("the file store does not answer", () => {
  const proof = { status: "handed_to_courier", proofType: "payment" };
  it.each([
    ["delivery proof", () => uploadDeliveryProofAction(form(proof)), "foto bukti"],
    ["First Build", () => uploadFirstBuildAction(form()), "foto rakitan"],
    ["revision", () => uploadRevisionBuildAction(form()), "foto rakitan"],
  ])("%s: says so, and changes nothing", async (_name, run, what) => {
    vi.mocked(uploadToR2).mockRejectedValueOnce(new Error("socket hang up"));
    const { result, logged } = await failing(run);
    expect(result).toEqual({ error: storageFailedMessage(what) });
    expect(logged).toContain("socket hang up");
    const ticket = await db.ticket.findUniqueOrThrow({
      where: { id: ticketId },
      select: { status: true, payment_proof_url: true, _count: { select: { attachments: true, status_logs: true } } },
    });
    expect(ticket).toEqual({ status: "done", payment_proof_url: null, _count: { attachments: 0, status_logs: 0 } });
  });
});

describe("the database refuses after the photo is stored", () => {
  it.each([
    ["First Build", () => uploadFirstBuildAction(form()), "foto sebelum dirakit"],
    ["revision", () => uploadRevisionBuildAction(form()), "foto revisi rakitan"],
  ])("%s: says to check first, and keeps the detail in the log", async (_name, run, what) => {
    vi.mocked(getFileType).mockReturnValueOnce("bukan_tipe" as never);
    const { result, logged } = await failing(run);
    expect(result).toEqual({ error: checkFirstMessage(what) });
    expect(logged).toContain("bukan_tipe");
  });

  it("delivery proof: the same", async () => {
    const { result, logged } = await failing(() =>
      uploadDeliveryProofAction(form({ status: "bukan_status", proofType: "payment" })),
    );
    expect(result).toEqual({ error: checkFirstMessage("bukti dan status tiket") });
    expect(logged).toContain("bukan_status");
  });
});

// BL6: the refusal was dropped, so staff read "Completed successfully".
describe("delivery proof — the status move", () => {
  const proof = { status: "completed", proofType: "progress" };
  const state = () =>
    db.ticket.findUniqueOrThrow({
      where: { id: ticketId },
      select: { status: true, progress_proof_url: true, _count: { select: { status_logs: true } } },
    });
  // Earlier cases leave half-written rows on the shared ticket, on purpose.
  const reset = async (status: "rma_process" | "waiting_pickup" | "done") => {
    await db.ticketStatusLog.deleteMany({ where: { ticket_id: ticketId } });
    await db.ticket.update({ where: { id: ticketId }, data: { status, progress_proof_url: "https://r2.test/lama.jpg" } });
    vi.mocked(deleteFromStorage).mockClear();
  };

  it("refused: gives the reason, keeps the ticket as it was and drops the photo", async () => {
    await reset("rma_process");
    expect(await uploadDeliveryProofAction(form(proof))).toEqual({ error: expect.stringContaining("sedang diproses RMA") });
    expect(await state()).toEqual({
      status: "rma_process",
      progress_proof_url: "https://r2.test/lama.jpg",
      _count: { status_logs: 0 },
    });
    expect(deleteFromStorage).toHaveBeenCalledExactlyOnceWith("https://r2.test/foto.jpg");
  });

  it("accepted: moves the ticket and records the proof", async () => {
    await reset("waiting_pickup");
    expect(await uploadDeliveryProofAction(form(proof))).toEqual({ success: true });
    expect(await state()).toEqual({
      status: "completed",
      progress_proof_url: "https://r2.test/foto.jpg",
      _count: { status_logs: 1 },
    });
    expect(deleteFromStorage).not.toHaveBeenCalled();
  });

  // Attachments are what the customer's page shows, and this is a payment receipt.
  it("payment: staff see it on the ticket, the customer's attachments do not change", async () => {
    await reset("done");
    await db.ticketAttachment.deleteMany({ where: { ticket_id: ticketId } });
    expect(await uploadDeliveryProofAction(form({ status: "handed_to_courier", proofType: "payment" }))).toEqual({ success: true });
    const ticket = await db.ticket.findUniqueOrThrow({
      where: { id: ticketId },
      select: { attachments: true, payment_proof_url: true, progress_proof_url: true },
    });
    expect(ticket.attachments).toEqual([]);
    expect(proofsOf(ticket)).toMatchObject([
      { proof: "payment-proof", file_url: "https://r2.test/foto.jpg" },
      { proof: "pickup-proof", file_url: "https://r2.test/lama.jpg" },
    ]);
  });
});

// The same fault was fixed in the RMA actions, then in creating a ticket, then
// here. An action answers in its own words; the raw message goes to the log.
it("no server action returns a raw error message", () => {
  const dir = join(process.cwd(), "app/actions");
  const offenders = readdirSync(dir)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .filter((f) => /\berror:[^\n]*\b(err|error|e)\??\.message/.test(readFileSync(join(dir, f), "utf8")));
  expect(offenders).toEqual([]);
});

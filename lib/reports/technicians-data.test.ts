/**
 * Which month a service ticket's work belongs to, against the local database:
 * the month it FIRST reached `done`, credited to the technician holding it —
 * except tickets made before 2027, which stay in December 2026.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { db } = await import("@/lib/db");
const { loadTargetData } = await import("./technicians-data");
const { summarizeTargets } = await import("./technicians");

const RUN = `tgt${Date.now().toString(36)}`;
const ids: Record<string, string> = {};
// A month no real data touches, so the counts are exactly the fixtures'.
const MONTH = "2031-03";
const IN_MONTH = new Date("2031-03-10T05:00:00Z");
const BEFORE = new Date("2031-02-20T05:00:00Z");
// 23:30 WIB on 31 March: still March in Batam (16:30 UTC).
const LAST_EVENING_WIB = new Date("2031-03-31T16:30:00Z");
const NEXT_MONTH = new Date("2031-04-02T05:00:00Z");

async function ticket(
  key: string,
  opts: { tech?: string; store?: string; type?: "service" | "cleaning" | "upgrade" | "pc_build"; done: Date[]; noCharge?: boolean; made?: Date },
) {
  const t = await db.ticket.create({
    data: {
      ticket_code: `${RUN}-${key}`,
      ticket_type: opts.type ?? "service",
      device_type: "Laptop_Office",
      status: "done",
      ...(opts.made ? { created_at: opts.made } : {}),
      technician_id: opts.tech === undefined ? ids.budi : opts.tech,
      store_location_id: ids[opts.store ?? "storeA"],
    },
    select: { id: true },
  });
  ids[key] = t.id;
  for (const at of opts.done) {
    await db.ticketStatusLog.create({
      data: { ticket_id: t.id, old_status: "on_progress", new_status: "done", changed_by: ids.budi, created_at: at },
    });
  }
  if (opts.noCharge) return;
  await db.ticketCharge.create({
    data: {
      ticket_id: t.id,
      kind: "service_fee",
      description: `${RUN} Ganti LCD`,
      quantity: 1,
      unit_price: 150000,
      service_job_id: ids.job,
      job_points: 2,
      created_by_id: ids.budi,
    },
  });
}

beforeAll(async () => {
  for (const key of ["storeA", "storeB"]) {
    ids[key] = (await db.storeLocation.create({ data: { name: `${RUN} ${key}`, code: `${RUN}${key}` }, select: { id: true } })).id;
  }
  for (const [key, active] of [["budi", true], ["siti", true], ["gone", false]] as const) {
    ids[key] = (
      await db.user.create({
        data: { name: `${RUN} ${key}`, email: `${RUN}.${key}@qc.local`, phone_number: "-", address: "-", role: "Technician", password: "x", is_active: active },
        select: { id: true },
      })
    ).id;
  }
  await db.technicianStoreAssignment.create({ data: { technician_id: ids.siti, store_id: ids.storeB } });
  ids.job = (await db.serviceJob.create({ data: { name: `${RUN} Ganti LCD`, points: 2 }, select: { id: true } })).id;

  await ticket("plain", { done: [IN_MONTH] });
  await ticket("lastEvening", { done: [LAST_EVENING_WIB] });
  await ticket("doneTwice", { done: [BEFORE, IN_MONTH] }); // first finished in February
  await ticket("nextMonth", { done: [NEXT_MONTH] });
  // A cleaning with an add-on job billed counts; a plain one does not (owner, 2026-11-20).
  await ticket("cleaning", { type: "cleaning", done: [IN_MONTH] });
  await ticket("cleaningPlain", { type: "cleaning", done: [IN_MONTH], noCharge: true });
  await ticket("upgradePlain", { type: "upgrade", done: [IN_MONTH], noCharge: true });
  await ticket("pcBuild", { type: "pc_build", done: [IN_MONTH] });
  await ticket("nobody", { tech: null as unknown as string, done: [IN_MONTH] });
  await ticket("byGone", { tech: ids.gone, done: [IN_MONTH] });
  // The turn of the year.
  await ticket("carried", { made: new Date("2026-12-31T16:59:59Z"), done: [new Date("2027-01-10T05:00:00Z")] });
  await ticket("carriedOld", { made: new Date("2026-11-11T05:00:00Z"), done: [new Date("2027-02-03T05:00:00Z")] });
  await ticket("newYear", { made: new Date("2026-12-31T17:00:00Z"), done: [new Date("2027-01-02T05:00:00Z")] }); // 00.00 WIB, 1 January
  await ticket("decDone", { made: new Date("2026-11-20T05:00:00Z"), done: [new Date("2026-12-05T05:00:00Z")] });
  await ticket("novDone", { made: new Date("2026-10-30T05:00:00Z"), done: [new Date("2026-11-05T05:00:00Z"), new Date("2027-01-05T05:00:00Z")] });
  await ticket("atStoreB", { tech: ids.siti, store: "storeB", done: [IN_MONTH] });
});

afterAll(async () => {
  await db.ticket.deleteMany({ where: { ticket_code: { startsWith: RUN } } });
  await db.serviceJob.deleteMany({ where: { name: { startsWith: RUN } } });
  await db.technicianStoreAssignment.deleteMany({ where: { technician_id: { in: [ids.budi, ids.siti, ids.gone] } } });
  await db.user.deleteMany({ where: { email: { startsWith: RUN } } });
  await db.storeLocation.deleteMany({ where: { name: { startsWith: RUN } } });
  await db.$disconnect();
});

const mine = (ticketIds: string[]) => ticketIds.filter((id) => Object.values(ids).includes(id));

describe("loadTargetData", () => {
  it("counts a service ticket, a PC build, or a cleaning with an add-on job in the month it first reached done, by WIB", async () => {
    const data = (await loadTargetData(MONTH, null))!;
    const got = mine(data.doneTickets.map((t) => t.ticketId)).sort();
    expect(got).toEqual([ids.plain, ids.lastEvening, ids.byGone, ids.atStoreB, ids.pcBuild, ids.cleaning].sort());
  });

  it("leaves out the ticket finished again, the next month's, cleanings and upgrades without an add-on, and tickets with nobody on them", async () => {
    const data = (await loadTargetData(MONTH, null))!;
    const got = data.doneTickets.map((t) => t.ticketId);
    for (const key of ["doneTwice", "nextMonth", "cleaningPlain", "upgradePlain", "nobody"]) expect(got).not.toContain(ids[key]);
    expect(mine((await loadTargetData("2031-02", null))!.doneTickets.map((t) => t.ticketId))).toEqual([ids.doneTwice]);
  });

  it("keeps a ticket made before 2027 in December 2026 however late it is finished, and moves no earlier month", async () => {
    const inMonth = async (m: string) => mine((await loadTargetData(m, ids.storeA))!.doneTickets.map((t) => t.ticketId)).sort();
    expect(await inMonth("2026-12")).toEqual([ids.carried, ids.carriedOld, ids.decDone].sort());
    expect(await inMonth("2027-01")).toEqual([ids.newYear]);
    expect(await inMonth("2027-02")).toEqual([]);
    expect(await inMonth("2026-11")).toEqual([ids.novDone]);
  });

  it("credits a deactivated technician's work to them, and lists them only because of it", async () => {
    const data = (await loadTargetData(MONTH, null))!;
    expect(data.technicians.map((t) => t.id)).toContain(ids.gone);
    const quiet = (await loadTargetData("2031-05", null))!;
    expect(quiet.technicians.map((t) => t.id)).not.toContain(ids.gone);
    expect(quiet.technicians.map((t) => t.id)).toContain(ids.budi);
  });

  it("narrows to one store: its tickets, and its technicians shown even with no work", async () => {
    const data = (await loadTargetData(MONTH, ids.storeB))!;
    expect(mine(data.doneTickets.map((t) => t.ticketId))).toEqual([ids.atStoreB]);
    const s = summarizeTargets(data.technicians, data.doneTickets, data.lines);
    expect(s.rows.find((r) => r.technician.id === ids.siti)).toMatchObject({ tickets: 1, jobs: 1, points: 2, revenue: 150000 });
    expect(data.technicians.map((t) => t.id)).not.toContain(ids.budi);
  });

  it("keeps a ticket whose points were taken off as work and takings, at 0 points", async () => {
    await db.ticket.update({ where: { id: ids.atStoreB }, data: { points_excluded_at: new Date() } });
    try {
      const data = (await loadTargetData(MONTH, ids.storeB))!;
      const s = summarizeTargets(data.technicians, data.doneTickets, data.lines);
      expect(s.rows.find((r) => r.technician.id === ids.siti)).toMatchObject({ tickets: 1, jobs: 1, points: 0, revenue: 150000 });
    } finally {
      await db.ticket.update({ where: { id: ids.atStoreB }, data: { points_excluded_at: null } });
    }
  });

  it("refuses a malformed month", async () => {
    expect(await loadTargetData("2031-13", null)).toBeNull();
  });
});

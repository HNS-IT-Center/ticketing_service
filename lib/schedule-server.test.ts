/** Whose day it is, HRIS or here, through the real queries on the local MariaDB. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn(), getSession: vi.fn(), requireRole: vi.fn() }));

const { db } = await import("@/lib/db");
const { loadAwayToday, loadSchedule } = await import("./schedule-server");
const { loadLeaveFactors } = await import("./day-off-server");

const RUN = `sch${Date.now().toString(36)}`;
const ids: Record<string, string> = {};
const at = (d: string) => new Date(`${d}T00:00:00Z`);
// 2029-01-01 is a Monday.
const [MON, TUE, WED, SUN] = ["2029-01-01", "2029-01-02", "2029-01-03", "2029-01-07"];
const noon = (d: string) => Date.parse(`${d}T05:00:00Z`);

beforeAll(async () => {
  for (const key of ["ani", "budi"]) {
    const u = await db.user.create({
      data: { name: `${RUN} ${key}`, email: `${RUN}.${key}@qc.local`, phone_number: "-", address: "-", role: "Technician", password: "x", shift: "morning", work_days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] },
      select: { id: true },
    });
    ids[key] = u.id;
  }
  await db.technicianDayOffRule.create({ data: { technician_id: ids.ani, replacement_id: ids.budi } });
  await db.technicianLeave.create({ data: { technician_id: ids.ani, date: at(TUE), reason: "Sakit" } });
  const pagi = { shift_name: "SHIFT PAGI", shift_start: "08:45", shift_end: "18:00" };
  await db.hrisScheduleDay.createMany({
    data: [
      { technician_id: ids.ani, date: at(MON), kind: "off" },
      { technician_id: ids.ani, date: at(TUE), kind: "work", ...pagi },
      { technician_id: ids.budi, date: at(MON), kind: "work", ...pagi, half_day: true },
    ],
  });
});
afterAll(async () => {
  await db.user.deleteMany({ where: { id: { in: [ids.ani, ids.budi] } } });
});

it("uses HRIS where it has the day, and this app's schedule only where it does not", async () => {
  const people = await db.user.findMany({ where: { id: { in: [ids.ani, ids.budi] } }, select: { id: true, name: true, shift: true, work_days: true } });
  const s = await loadSchedule(people, [MON, TUE, WED, SUN]);
  // Off in HRIS on a Monday: the fixed replacement covers that day too.
  expect(s.resolved(ids.ani, MON)).toEqual({ source: "hris", cell: { kind: "off", by: `${RUN} budi` } });
  expect(s.resolved(ids.budi, MON)).toMatchObject({ source: "hris", cell: { hours: "08:45–18:00", halfDay: true, covers: [`${RUN} ani`] } });
  // Leave noted here on a day HRIS has as work: HRIS decides, the local record stays to compare.
  expect(s.resolved(ids.ani, TUE)).toMatchObject({ source: "hris", cell: { kind: "shift", name: "SHIFT PAGI" } });
  expect(s.local(ids.ani, TUE)).toEqual({ kind: "leave", reason: "Sakit" });
  expect(s.resolved(ids.ani, WED)).toMatchObject({ source: "local", cell: { kind: "shift", shift: "morning" } });
  expect(s.resolved(ids.ani, SUN)).toMatchObject({ source: "local", cell: { kind: "off" } });
});

it("flags who is not in today, from the same reading", async () => {
  const monday = await loadAwayToday(noon(MON));
  expect(monday[ids.ani]).toBe("libur");
  expect(monday[ids.budi]).toBeUndefined();
  expect((await loadAwayToday(noon(TUE)))[ids.ani]).toBeUndefined();
});

it("keeps next month's target whole until HRIS has sent the whole month", async () => {
  const state = vi.spyOn(db.hrisScheduleSync, "findUnique").mockResolvedValue({ use_from_month: "2027-01" } as never);
  try {
    expect((await loadLeaveFactors([ids.ani], "2029-01")).size).toBe(0);
    await db.hrisScheduleDay.create({ data: { technician_id: ids.ani, date: at("2029-01-31"), kind: "absent" } });
    expect((await loadLeaveFactors([ids.ani], "2029-01")).get(ids.ani)).toMatchObject({ scheduled: 2, leave: 1, factor: 0.5 });
  } finally {
    state.mockRestore();
  }
});

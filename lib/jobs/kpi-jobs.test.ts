/**
 * The HRIS pull, the month lock and the reminders, against the local MariaDB
 * (vitest.setup.ts refuses any other) with HRIS stubbed at the HTTP layer.
 * The shared rows it touches (the sync state, the January 2027 lock) are put
 * back in afterAll.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));
const session = { userId: "", role: "Administrator", name: "QC" };
vi.mock("@/lib/session", () => ({ requireSession: async () => session, getSession: async () => session, requireRole: async () => session }));
vi.mock("@/lib/page-access", () => ({ requirePage: async () => session }));

const { db } = await import("@/lib/db");
const { syncHrisSchedule, syncHrisScheduleIfDue, saveHrisSourceMonth } = await import("@/lib/hris/schedule-sync");
const { lockDueMonths, sendDueReminder } = await import("./kpi-jobs");
const { loadKpiRows } = await import("@/lib/hris/technician-kpi-server");
const { loadTechnicianMonth } = await import("@/lib/hris/technician-month");
const { loadTargetData } = await import("@/lib/reports/technicians-data");
const { saveTargetAction } = await import("@/app/actions/targets");
const { setHrisSourceAction } = await import("@/app/actions/hris-schedule");

const RUN = `kjb${Date.now().toString(36)}`;
const MONTH = "2027-01";
const wib = (y: number, m: number, d: number, h = 0, min = 0) => Date.UTC(y, m - 1, d, h - 7, min);
const ids: Record<string, string> = {};
let before: Awaited<ReturnType<typeof db.hrisScheduleSync.findUnique>>;

/** January 2027 as HRIS would answer it: `absent` days away, Sundays off, everyone else at work. */
function januaryDays(absent: string[]) {
  return Array.from({ length: 31 }, (_, i) => {
    const date = `2027-01-${String(i + 1).padStart(2, "0")}`;
    if (absent.includes(date)) return { date, status: "ABSENT", reason: "SICK" };
    return new Date(`${date}T00:00:00Z`).getUTCDay() === 0 ? { date, status: "OFF", reason: "WEEKLY_OFF" } : { date, status: "WORK", reason: null, shift: { name: "SHIFT PAGI", start: "08:45", end: "18:00" }, halfDay: false };
  });
}
const answer = (absent: string[], over: object = {}) => ({
  data: [
    { user: { id: "h1", name: "ANI", email: "lain@hris.local", ssoSub: `${RUN}-ani` }, days: januaryDays(absent) },
    { user: { id: "h2", name: "ORANG LAIN", email: "x@hris.local", ssoSub: null }, days: januaryDays([]) },
  ],
  meta: { page: 1, hasMore: false, total: 2, ...over },
});
const fetchMock = vi.fn();
const respond = (body: unknown, status = 200) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("HRIS_API_TOKEN", "hris_test");
  vi.stubEnv("HRIS_API_URL", "http://hris.test");
  before = await db.hrisScheduleSync.findUnique({ where: { id: "schedule" } });
  if (await db.kpiMonthFreeze.findUnique({ where: { month: MONTH } })) throw new Error("January 2027 is already locked in this database.");
  const store = await db.storeLocation.create({ data: { name: `${RUN} Toko`, code: RUN.toUpperCase() }, select: { id: true } });
  ids.store = store.id;
  for (const key of ["ani", "budi"]) {
    const u = await db.user.create({
      data: { name: `${RUN} ${key}`, email: `${RUN}.${key}@qc.local`, phone_number: "-", address: "-", role: "Technician", password: "x", sso_sub: `${RUN}-${key}`, work_days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] },
      select: { id: true },
    });
    ids[key] = u.id;
  }
  await db.technicianStoreAssignment.create({ data: { technician_id: ids.ani, store_id: ids.store } });
  await db.technicianTarget.create({ data: { scope: ids.ani, effective_month: MONTH, points: 100 } });
  const ticket = await db.ticket.create({
    data: {
      ticket_code: `${RUN}-1`, ticket_type: "service", device_type: "Laptop_Office", device_name: "Laptop uji", status: "done", is_for_self: false, customer_name: "Uji",
      user_id: ids.budi, technician_id: ids.ani, store_location_id: ids.store,
      status_logs: { create: { new_status: "done", changed_by: ids.ani, created_at: new Date(wib(2027, 1, 12, 10)) } },
    },
    select: { id: true },
  });
  ids.ticket = ticket.id;
  const job = await db.serviceJob.create({ data: { name: `${RUN} Jasa`, points: 5 }, select: { id: true } });
  ids.job = job.id;
  const line = await db.ticketCharge.create({
    data: { ticket_id: ids.ticket, kind: "service_fee", description: `${RUN} Jasa`, quantity: 2, unit_price: 100_000, service_job_id: ids.job, job_points: 5, created_by_id: ids.ani },
    select: { id: true },
  });
  ids.line = line.id;
});

afterEach(() => fetchMock.mockReset());

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await db.kpiMonthFreeze.deleteMany({ where: { month: MONTH } });
  await db.hrisScheduleSync.deleteMany({ where: { id: "schedule" } });
  if (before) await db.hrisScheduleSync.create({ data: before });
  await db.jobRun.deleteMany({ where: { key: { startsWith: "kpi-reminder:2027-01:" } } });
  await db.notification.deleteMany({ where: { type: "kpi_check", reference_id: MONTH } });
  await db.technicianTarget.deleteMany({ where: { scope: { in: [ids.ani, ids.budi] } } });
  if (ids.ticket) await db.ticket.delete({ where: { id: ids.ticket } });
  await db.serviceJob.deleteMany({ where: { id: ids.job } });
  await db.user.deleteMany({ where: { id: { in: [ids.ani, ids.budi] } } });
  await db.storeLocation.deleteMany({ where: { id: ids.store } });
});

const kinds = async (id: string) => (await db.hrisScheduleDay.findMany({ where: { technician_id: id }, orderBy: { date: "asc" } })).map((d) => d.kind);
const kpi = async (id: string) => (await loadKpiRows(MONTH)).find((r) => r.user.id === id)!;
const NOW = wib(2027, 1, 20, 9);

describe("the pull", () => {
  it("stores the days of whoever it can match, and sends the token only as a header", async () => {
    respond(answer(["2027-01-05"]));
    expect(await syncHrisSchedule(NOW)).toMatchObject({ ok: true, matched: 1 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://hris.test/api/v1/schedule?from=2027-01-01&to=2027-02-03&page=1");
    expect(init.headers.Authorization).toBe("Bearer hris_test");
    const stored = await kinds(ids.ani);
    expect(stored).toHaveLength(31);
    expect(stored[4]).toBe("absent");
    expect(await kinds(ids.budi)).toEqual([]);
    const [monday] = await db.hrisScheduleDay.findMany({ where: { technician_id: ids.ani, date: new Date("2027-01-04T00:00:00Z") } });
    expect(monday).toMatchObject({ shift_name: "SHIFT PAGI", shift_start: "08:45", shift_end: "18:00", half_day: false });
  });

  it("replaces a corrected day, and keeps the last copy when the answer is bad or HRIS is down", async () => {
    respond(answer(["2027-01-06", "2027-01-07"]));
    await syncHrisSchedule(NOW);
    const good = await kinds(ids.ani);
    expect(good.slice(4, 7)).toEqual(["work", "absent", "absent"]);

    for (const [body, status] of [[{ error: "x" }, 401], [{ error: "x" }, 500], [{ data: "?" }, 200], [answer([], { total: 3 }), 200]] as const) {
      respond(body, status);
      expect(await syncHrisSchedule(NOW)).toMatchObject({ ok: false });
    }
    fetchMock.mockRejectedValueOnce(new Error("down"));
    expect(await syncHrisSchedule(NOW)).toEqual({ ok: false, error: "HRIS tidak bisa dihubungi." });
    expect(await kinds(ids.ani)).toEqual(good);
    expect((await db.hrisScheduleSync.findUnique({ where: { id: "schedule" } }))?.last_error).toBe("HRIS tidak bisa dihubungi.");
  });

  it("runs hourly, not on every tick", async () => {
    await syncHrisScheduleIfDue(NOW + 5 * 60_000);
    expect(fetchMock).not.toHaveBeenCalled();
    respond(answer(["2027-01-06", "2027-01-07"]));
    await syncHrisScheduleIfDue(NOW + 60 * 60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("which leave a target uses", () => {
  it("is this app's own until the month chosen, then HRIS; the row keeps its shape", async () => {
    expect(await kpi(ids.ani)).toMatchObject({ target: { points: 100 }, leaveDays: 0, actual: { points: 10, jobs: 2, revenue: 200_000 } });
    await saveHrisSourceMonth("2027-02");
    expect((await kpi(ids.ani)).leaveDays).toBe(0);
    await saveHrisSourceMonth(MONTH);
    // 26 working days, 2 of them away: 24/26 of 100.
    const row = await kpi(ids.ani);
    expect(row).toMatchObject({ target: { points: 92 }, targetAsSet: { points: 100 }, leaveDays: 2 });
    expect(Object.keys(row).sort()).toEqual(["actual", "leaveDays", "notes", "target", "targetAsSet", "user"]);
    // Budi is not in HRIS: whole target, not a made-up one.
    expect((await kpi(ids.budi)).leaveDays).toBe(0);
  });

  it("cannot start before January 2027", async () => {
    expect(await setHrisSourceAction("2026-12")).toEqual({ error: "Data HRIS baru bisa dipakai mulai Januari 2027." });
  });
});

describe("the reminders", () => {
  it("tell each active technician once per reminder, however often the clock ticks", async () => {
    const mine = () => db.notification.count({ where: { user_id: ids.ani, type: "kpi_check", reference_id: MONTH } });
    const [a, b] = await Promise.all([sendDueReminder(wib(2027, 2, 1, 8)), sendDueReminder(wib(2027, 2, 1, 8))]);
    expect(Math.min(a, b)).toBe(0);
    expect(Math.max(a, b)).toBeGreaterThan(1);
    expect(await sendDueReminder(wib(2027, 2, 2, 9))).toBe(0);
    expect(await mine()).toBe(1);
    await sendDueReminder(wib(2027, 2, 3, 8));
    expect(await mine()).toBe(2);
  });
});

describe("the lock", () => {
  it("waits for the end of the 4th, pulls HRIS once more, and locks once", async () => {
    expect(await lockDueMonths(wib(2027, 2, 4, 23, 59))).toEqual([]);
    fetchMock.mockRejectedValueOnce(new Error("down"));
    expect(await lockDueMonths(wib(2027, 2, 5))).toEqual([MONTH]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await lockDueMonths(wib(2027, 2, 5, 1))).toEqual([]);
  });

  it("keeps bill, target and leave as they were, on every screen", async () => {
    const locked = await kpi(ids.ani);
    expect(locked).toMatchObject({ actual: { points: 10, jobs: 2, revenue: 200_000 }, target: { points: 92 }, leaveDays: 2 });

    await db.ticketCharge.update({ where: { id: ids.line }, data: { quantity: 9, job_points: 50 } });
    await db.technicianTarget.updateMany({ where: { scope: ids.ani }, data: { points: 1 } });
    await db.hrisScheduleDay.updateMany({ where: { technician_id: ids.ani }, data: { kind: "absent" } });
    await saveHrisSourceMonth(null);
    expect(await kpi(ids.ani)).toEqual(locked);

    const mine = await loadTechnicianMonth(ids.ani, MONTH);
    expect(mine).toMatchObject({ points: 10, target: { points: 92, leaveDays: 2 }, tickets: [{ code: `${RUN}-1`, points: 10, issues: [] }] });
    expect((await loadTechnicianMonth(ids.budi, MONTH)).tickets).toEqual([]);

    // Per store: its own technicians and work, as the live report lists them.
    const here = (await loadTargetData(MONTH, ids.store))!;
    expect(here.technicians.map((t) => t.id)).toEqual([ids.ani]);
    expect(here.lines).toHaveLength(1);
    expect((await loadTargetData(MONTH, "toko-lain"))!.lines).toEqual([]);
  });

  it("refuses a new target or leave source for a locked month", async () => {
    session.userId = ids.ani;
    const fd = new FormData();
    fd.set("month", MONTH);
    fd.set("scope", "default");
    fd.set("points", "10");
    expect(await setHrisSourceAction(MONTH)).toEqual({ error: "KPI Januari 2027 sudah dikunci." });
    expect(await saveTargetAction(fd)).toEqual({ error: "KPI Januari 2027 sudah dikunci. Buka bulan berikutnya untuk mengubah target." });
  });
});

import { describe, it, expect } from "vitest";
import { dailyEventOf, dailyPage, dailyRows, parseDailyRange, wibDayOf, type DailyTicketInfo, type StatusLogRow, type TimeLogRow } from "./technician-daily";

const NOW = Date.parse("2026-12-28T05:00:00Z"); // 12.00 WIB
const at = (iso: string) => new Date(iso);
const log = (over: Partial<StatusLogRow> & { at: Date }): StatusLogRow => ({
  ticketId: "t1",
  userId: "u1",
  oldStatus: "on_progress",
  newStatus: "on_progress",
  ...over,
});
const info = (id: string, over: Partial<DailyTicketInfo> = {}): DailyTicketInfo => ({
  id,
  code: `SRV-${id}`,
  type: "service",
  unit: "ASUS X441",
  store: "Nagoya Hill",
  status: "done",
  jobs: [],
  ...over,
});

describe("parseDailyRange", () => {
  it("turns WIB days into instants, both ends included", () => {
    const r = parseDailyRange("2026-12-27", "2026-12-28", NOW);
    if (!r.ok) throw new Error(r.error);
    expect(r.value.start.toISOString()).toBe("2026-12-26T17:00:00.000Z");
    expect(r.value.end.toISOString()).toBe("2026-12-28T17:00:00.000Z");
  });

  it("refuses missing, malformed, reversed, future and too long ranges", () => {
    for (const [from, to] of [
      [null, "2026-12-28"],
      ["2026-12-28", null],
      ["28-12-2026", "2026-12-28"],
      ["2026-02-30", "2026-03-01"],
      ["2026-12-28", "2026-12-27"],
      ["2026-12-28", "2026-12-29"],
      ["2026-10-01", "2026-12-28"],
    ] as const) {
      expect(parseDailyRange(from, to, NOW).ok, `${from}..${to}`).toBe(false);
    }
  });

  it("knows today by WIB, not UTC", () => {
    // 00.30 WIB on the 29th is still the 28th in UTC.
    expect(parseDailyRange("2026-12-29", "2026-12-29", Date.parse("2026-12-28T17:30:00Z")).ok).toBe(true);
    expect(wibDayOf(at("2026-12-28T17:00:00Z"))).toBe("2026-12-29");
    expect(wibDayOf(at("2026-12-28T16:59:59Z"))).toBe("2026-12-28");
  });
});

describe("dailyEventOf", () => {
  const t = at("2026-12-28T03:00:00Z");
  it("reads the technician's own moves", () => {
    const kind = (oldStatus: string | null, newStatus: string) => dailyEventOf(log({ at: t, oldStatus, newStatus }), []);
    expect(kind("waiting", "on_progress")).toBe("start");
    expect(kind("on_progress", "done")).toBe("done");
    expect(kind("on_progress", "rma_process")).toBe("rma");
    expect(kind("on_progress", "cancelled")).toBe("cancel");
    expect(kind("on_progress", "rejected")).toBe("reject");
  });

  it("does not call intake, handing back or assignment work", () => {
    for (const [a, b] of [
      [null, "waiting"],
      ["waiting", "waiting"],
      ["done", "ready_for_pickup"],
      ["ready_for_pickup", "completed"],
      ["done", "handed_to_courier"],
      ["delivered", "completed"],
      ["rma_process", "done"],
    ] as const) {
      expect(dailyEventOf(log({ at: t, oldStatus: a, newStatus: b }), []), `${a}>${b}`).toBeNull();
    }
  });

  it("tells pause, resume and a photo upload apart by the time log written with it", () => {
    const time = (event: string, ms: number): TimeLogRow => ({ ticketId: "t1", event, at: new Date(t.getTime() + ms) });
    expect(dailyEventOf(log({ at: t }), [time("PAUSE", 12)])).toBe("pause");
    expect(dailyEventOf(log({ at: t }), [time("RESUME", -8)])).toBe("resume");
    // A pause and a resume within the window: the nearer one is this row's.
    expect(dailyEventOf(log({ at: t }), [time("PAUSE", -3_000), time("RESUME", 5)])).toBe("resume");
    expect(dailyEventOf(log({ at: t }), [])).toBeNull();
    expect(dailyEventOf(log({ at: t }), [time("PAUSE", 60_000)])).toBeNull();
    expect(dailyEventOf(log({ at: t }), [{ ticketId: "other", event: "PAUSE", at: t }])).toBeNull();
    expect(dailyEventOf(log({ at: t }), [time("DONE", 0)])).toBeNull();
  });
});

describe("dailyRows", () => {
  const users = [
    { id: "u2", email: "b@x", sso_sub: null },
    { id: "u1", email: "a@x", sso_sub: "sub-a" },
  ];

  it("groups by technician, WIB day and ticket, and keeps who did it", () => {
    const rows = dailyRows({
      users,
      statusLogs: [
        log({ at: at("2026-12-27T16:58:00Z"), oldStatus: "waiting" }), // 23.58 WIB on the 27th
        log({ at: at("2026-12-27T17:05:00Z"), newStatus: "done" }), // 00.05 WIB on the 28th
        // The ticket was moved to u2 later; what u1 did stays u1's.
        log({ at: at("2026-12-28T02:00:00Z"), ticketId: "t2", userId: "u2", oldStatus: "waiting" }),
        log({ at: at("2026-12-28T04:00:00Z"), ticketId: "t2", userId: "u2", newStatus: "rma_process" }),
      ],
      timeLogs: [],
      tickets: new Map([
        ["t1", info("t1", { jobs: [{ name: "Instal ulang", qty: 1 }] })],
        ["t2", info("t2", { type: "warranty_claim", unit: null, status: "rma_process" })],
      ]),
    });
    expect(rows.map((r) => r.user)).toEqual([
      { id: "u1", email: "a@x", ssoSub: "sub-a" },
      { id: "u2", email: "b@x", ssoSub: null },
    ]);
    expect(rows[0].days.map((d) => [d.date, d.tickets.map((t) => [t.code, t.events.map((e) => e.kind)])])).toEqual([
      ["2026-12-27", [["SRV-t1", ["start"]]]],
      ["2026-12-28", [["SRV-t1", ["done"]]]],
    ]);
    expect(rows[1].days).toEqual([
      {
        date: "2026-12-28",
        tickets: [
          {
            code: "SRV-t2",
            type: "warranty_claim",
            unit: null,
            store: "Nagoya Hill",
            status: "rma_process",
            jobs: [],
            events: [
              { kind: "start", at: "2026-12-28T02:00:00.000Z" },
              { kind: "rma", at: "2026-12-28T04:00:00.000Z" },
            ],
          },
        ],
      },
    ]);
  });

  it("lists a technician with nothing done, and no day for non-work", () => {
    const rows = dailyRows({
      users,
      statusLogs: [log({ at: at("2026-12-28T02:00:00Z"), oldStatus: "done", newStatus: "ready_for_pickup" })],
      timeLogs: [],
      tickets: new Map([["t1", info("t1")]]),
    });
    expect(rows.map((r) => r.days)).toEqual([[], []]);
  });
});

describe("dailyPage", () => {
  const range = { from: "2026-12-28", to: "2026-12-28", start: at("2026-12-27T17:00:00Z"), end: at("2026-12-28T17:00:00Z") };
  const rows = ["a", "b", "c"].map((id) => ({ user: { id, email: `${id}@x`, ssoSub: null }, days: [] }));
  it("pages by technician", () => {
    const first = dailyPage(rows, range, 1, 2, NOW);
    expect(first.meta).toEqual({ from: "2026-12-28", to: "2026-12-28", page: 1, limit: 2, total: 3, totalPages: 2, hasMore: true, generatedAt: "2026-12-28T05:00:00.000Z" });
    expect(dailyPage(rows, range, 2, 2, NOW).data.map((r) => r.user.id)).toEqual(["c"]);
    expect(dailyPage(rows, range, 9, 2, NOW)).toMatchObject({ meta: { hasMore: false }, data: [] });
  });
});

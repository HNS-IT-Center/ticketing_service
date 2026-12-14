import { describe, expect, it } from "vitest";
import { kpiPage, kpiRows, parseKpiMonth, parseKpiPaging, type KpiRow } from "./technician-kpi";
import type { TechnicianTarget } from "@/lib/reports/technicians";
import type { TargetRow } from "@/lib/reports/targets";

// 14 Dec 2026, 10:00 WIB.
const NOW = Date.UTC(2026, 11, 14, 3);

describe("parseKpiMonth", () => {
  it("needs YYYY-MM", () => {
    for (const bad of [null, "", "2026-1", "2026/11", "11-2026", "2026-13", "2026-00", "2026-11-01", "abc"]) {
      expect(parseKpiMonth(bad, NOW).ok, String(bad)).toBe(false);
    }
  });

  it("refuses a month that has not started (WIB)", () => {
    expect(parseKpiMonth("2027-01", NOW)).toMatchObject({ ok: false });
    // 30 Nov 23:30 WIB is still November: December has not started.
    expect(parseKpiMonth("2026-12", Date.UTC(2026, 10, 30, 16, 30))).toMatchObject({ ok: false });
    // 1 Dec 00:30 WIB (30 Nov 17:30 UTC) is December.
    expect(parseKpiMonth("2026-12", Date.UTC(2026, 10, 30, 17, 30))).toEqual({ ok: true, value: { month: "2026-12", final: false } });
  });

  it("marks the current month not final and a past one final", () => {
    expect(parseKpiMonth("2026-12", NOW)).toEqual({ ok: true, value: { month: "2026-12", final: false } });
    expect(parseKpiMonth("2026-11", NOW)).toEqual({ ok: true, value: { month: "2026-11", final: true } });
    expect(parseKpiMonth(" 2025-01 ", NOW)).toEqual({ ok: true, value: { month: "2025-01", final: true } });
  });
});

describe("parseKpiPaging", () => {
  it("defaults to page 1, 100 rows", () => {
    expect(parseKpiPaging(null, null)).toEqual({ ok: true, page: 1, limit: 100 });
    expect(parseKpiPaging("", "")).toEqual({ ok: true, page: 1, limit: 100 });
  });

  it("caps limit at 200", () => {
    expect(parseKpiPaging("2", "500")).toEqual({ ok: true, page: 2, limit: 200 });
    expect(parseKpiPaging("1", "25")).toEqual({ ok: true, page: 1, limit: 25 });
  });

  it("refuses anything that is not a positive integer", () => {
    for (const [p, l] of [["0", null], ["-1", null], ["1.5", null], ["x", null], [null, "0"], [null, "-5"], [null, "ten"]] as const) {
      expect(parseKpiPaging(p, l).ok, `${p}/${l}`).toBe(false);
    }
  });
});

function summary(id: string, over: Partial<TechnicianTarget> = {}): TechnicianTarget {
  return {
    technician: { id, name: `Nama ${id}` },
    tickets: 0,
    jobs: 0,
    revenue: 0,
    unpriced: 0,
    points: 0,
    untyped: 0,
    byJob: [],
    ...over,
  };
}
const user = (id: string, sso: string | null = `sso-${id}`) => [id, { email: `${id}@hns.test`, sso_sub: sso }] as const;
const target = (scope: string, effective_month: string, jobs: number | null, revenue: number | null, points: number | null, use_default = false): TargetRow => ({
  scope,
  effective_month,
  jobs,
  revenue,
  points,
  use_default,
});

describe("kpiRows", () => {
  const month = "2026-11";

  it("gives the report's figures, the target in force, and no name", () => {
    const rows = kpiRows({
      month,
      summary: [summary("b", { jobs: 48, revenue: 9_600_000, points: 410, untyped: 2, unpriced: 1, tickets: 30 })],
      users: new Map([user("b")]),
      targetRows: [target("default", "2026-10", 50, 10_000_000, 400)],
      leave: new Map(),
    });
    expect(rows).toEqual([
      {
        user: { id: "b", email: "b@hns.test", ssoSub: "sso-b" },
        actual: { jobs: 48, revenue: 9_600_000, points: 410 },
        target: { jobs: 50, revenue: 10_000_000, points: 400 },
        targetAsSet: { jobs: 50, revenue: 10_000_000, points: 400 },
        leaveDays: 0,
        notes: { untypedJobs: 2, unpricedLines: 1 },
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain("Nama");
  });

  it("keeps a technician with no work, at zero", () => {
    const [row] = kpiRows({ month, summary: [summary("z")], users: new Map([user("z", null)]), targetRows: [], leave: new Map() });
    expect(row.actual).toEqual({ jobs: 0, revenue: 0, points: 0 });
    expect(row.user.ssoSub).toBeNull();
  });

  it("sends target null when none is set, and null on a measure without one", () => {
    const none = kpiRows({ month, summary: [summary("a")], users: new Map([user("a")]), targetRows: [], leave: new Map() });
    expect(none[0].target).toBeNull();
    expect(none[0].targetAsSet).toBeNull();

    const partial = kpiRows({
      month,
      summary: [summary("a")],
      users: new Map([user("a")]),
      targetRows: [target("a", "2026-11", null, null, 300)],
      leave: new Map(),
    });
    expect(partial[0].target).toEqual({ jobs: null, revenue: null, points: 300 });
  });

  it("uses a technician's own target over the default, and the default when they are set back to it", () => {
    const rows = kpiRows({
      month,
      summary: [summary("own"), summary("back")],
      users: new Map([user("own"), user("back")]),
      targetRows: [
        target("default", "2026-01", 50, null, 400),
        target("own", "2026-11", 70, null, 600),
        target("back", "2026-11", null, null, null, true),
        // Not in force yet in November.
        target("own", "2026-12", 1, null, 1),
      ],
      leave: new Map(),
    });
    expect(rows.find((r) => r.user.id === "own")?.target).toEqual({ jobs: 70, revenue: null, points: 600 });
    expect(rows.find((r) => r.user.id === "back")?.target).toEqual({ jobs: 50, revenue: null, points: 400 });
  });

  it("cuts the target for leave, as the report's bars do, and keeps the target as set beside it", () => {
    const [row] = kpiRows({
      month,
      summary: [summary("c")],
      users: new Map([user("c")]),
      targetRows: [target("default", "2026-11", 50, 10_000_000, 400)],
      leave: new Map([["c", { scheduled: 20, leave: 5, factor: 0.75 }]]),
    });
    expect(row.target).toEqual({ jobs: 38, revenue: 7_500_000, points: 300 });
    expect(row.targetAsSet).toEqual({ jobs: 50, revenue: 10_000_000, points: 400 });
    expect(row.leaveDays).toBe(5);
  });

  it("orders by id and leaves out a row with no account", () => {
    const rows = kpiRows({
      month,
      summary: [summary("c", { points: 99 }), summary("a"), summary("gone"), summary("b")],
      users: new Map([user("a"), user("b"), user("c")]),
      targetRows: [],
      leave: new Map(),
    });
    expect(rows.map((r) => r.user.id)).toEqual(["a", "b", "c"]);
  });
});

describe("kpiPage", () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({ user: { id: String(i) } }) as KpiRow);
  const month = { month: "2026-11", final: true };

  it("pages and says whether there is more", () => {
    const p1 = kpiPage(rows, month, 1, 2, NOW);
    expect(p1.data.map((r) => r.user.id)).toEqual(["0", "1"]);
    expect(p1.meta).toEqual({
      month: "2026-11",
      final: true,
      page: 1,
      limit: 2,
      total: 5,
      totalPages: 3,
      hasMore: true,
      generatedAt: "2026-12-14T03:00:00.000Z",
    });
    const p3 = kpiPage(rows, month, 3, 2, NOW);
    expect(p3.data.map((r) => r.user.id)).toEqual(["4"]);
    expect(p3.meta.hasMore).toBe(false);
  });

  it("answers a page past the end with nothing, and an empty month with one empty page", () => {
    expect(kpiPage(rows, month, 9, 2, NOW)).toMatchObject({ data: [], meta: { hasMore: false, totalPages: 3 } });
    expect(kpiPage([], month, 1, 100, NOW).meta).toMatchObject({ total: 0, totalPages: 1, hasMore: false });
  });
});

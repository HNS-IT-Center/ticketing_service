import { describe, expect, it } from "vitest";
import { awayLabel, cellText, resolveCell, resolveWeek, scheduleCell, scheduleDifferences, weekOf, type ScheduleCell } from "./store-schedule";
import type { HrisDay } from "@/lib/hris/schedule";

const tech = { id: "a", name: "Rianto", shift: "morning", workDays: ["Mon", "Tue"] };
const name = (id: string) => ({ a: "Rianto", b: "Mitchel" })[id] ?? id;

describe("weeks", () => {
  it("starts on Monday, in WIB", () => {
    expect(weekOf("2026-11-12").monday).toBe("2026-11-09");
    // 00:30 WIB on Monday 16 Nov is still Sunday in UTC.
    expect(resolveWeek(undefined, Date.parse("2026-11-15T17:30:00Z")).monday).toBe("2026-11-16");
    expect(resolveWeek("bukan", Date.parse("2026-11-12T03:00:00Z")).days).toHaveLength(7);
  });
});

describe("scheduleCell", () => {
  it("follows the weekly pattern", () => {
    expect(scheduleCell(tech, "2026-11-09", [], [], name)).toEqual({ kind: "shift", shift: "morning" });
    expect(scheduleCell(tech, "2026-11-11", [], [], name)).toEqual({ kind: "off" });
    expect(scheduleCell({ ...tech, workDays: null }, "2026-11-09", [], [], name)).toEqual({ kind: "unset" });
  });
  it("puts leave before a swap, and a swap before the pattern", () => {
    const leaves = [{ technicianId: "a", day: "2026-11-09", reason: "Sakit" }];
    const swaps = [
      { originalId: "a", overrideId: "b", day: "2026-11-10", shift: "noon" },
      { originalId: "b", overrideId: "a", day: "2026-11-11", shift: "noon" },
    ];
    expect(scheduleCell(tech, "2026-11-09", leaves, swaps, name)).toEqual({ kind: "leave", reason: "Sakit" });
    expect(scheduleCell(tech, "2026-11-10", leaves, swaps, name)).toEqual({ kind: "covered", by: "Mitchel" });
    expect(scheduleCell(tech, "2026-11-11", leaves, swaps, name)).toEqual({ kind: "covering", for: "Mitchel", shift: "noon" });
  });
});

describe("the schedule set in HRIS", () => {
  const work: HrisDay = { date: "2026-12-29", kind: "work", shift: { name: "SHIFT PAGI", start: "08:45", end: "18:00" } };
  const localLeave: ScheduleCell = { kind: "leave", reason: "Sakit gigi" };

  it("wins over the whole local day, and the local one stands only where HRIS has nothing", () => {
    expect(resolveCell(localLeave, undefined)).toEqual({ cell: localLeave, source: "local" });
    const r = resolveCell(localLeave, work, { covers: ["Mitchel"] });
    expect(r).toMatchObject({ source: "hris", cell: { kind: "shift", hours: "08:45–18:00" } });
    expect(cellText(r.cell)).toEqual({ main: "08:45–18:00", sub: "SHIFT PAGI · ganti Mitchel" });
    expect(cellText(resolveCell(localLeave, { date: "2026-12-29", kind: "work", halfDay: true }).cell)).toEqual({ main: "Masuk", sub: "½ hari" });
    expect(resolveCell(localLeave, { date: "2026-12-29", kind: "absent" }).cell).toEqual({ kind: "leave", reason: null });
    expect(resolveCell(localLeave, { date: "2026-12-29", kind: "off" }, { by: "Mitchel" }).cell).toEqual({ kind: "off", by: "Mitchel" });
  });

  it("names who is not in, and says nothing when nobody knows", () => {
    expect(awayLabel({ kind: "off" })).toBe("libur");
    for (const c of [localLeave, { kind: "inactive" }, { kind: "covered", by: "B" }] as ScheduleCell[]) expect(awayLabel(c)).toBe("tidak masuk");
    for (const c of [{ kind: "unset" }, { kind: "shift", shift: null }, { kind: "covering", for: "B", shift: null }] as ScheduleCell[]) expect(awayLabel(c)).toBeNull();
  });

  it("lists only real differences, one row per kind, without the leave's reason", () => {
    const row = (day: string, local: ScheduleCell, hris?: HrisDay) => ({ technicianId: "a", name: "Rianto", day, local, hris });
    const pagi: ScheduleCell = { kind: "shift", shift: "morning" };
    const off = (date: string): HrisDay => ({ date, kind: "off" });
    expect(
      scheduleDifferences([
        row("2026-12-28", pagi, work),
        row("2026-12-29", pagi, off("2026-12-29")),
        row("2026-12-30", pagi, off("2026-12-30")),
        row("2026-12-31", localLeave, work),
        row("2027-01-01", { kind: "shift", shift: "noon" }, work),
        row("2027-01-02", pagi),
        row("2027-01-03", { kind: "unset" }, work),
        row("2027-01-04", localLeave, off("2027-01-04")),
        row("2027-01-05", { kind: "shift", shift: "noon" }, { ...work, halfDay: true }),
      ]),
    ).toEqual([
      { technicianId: "a", name: "Rianto", local: "Pagi", hris: "Libur", days: ["2026-12-29", "2026-12-30"] },
      { technicianId: "a", name: "Rianto", local: "Cuti / izin", hris: "Masuk 08:45–18:00", days: ["2026-12-31"] },
      { technicianId: "a", name: "Rianto", local: "Siang", hris: "Masuk 08:45–18:00", days: ["2027-01-01"] },
    ]);
  });
});

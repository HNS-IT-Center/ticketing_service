import { describe, expect, it } from "vitest";
import { addMonths, deadlineText, dueReminder, kpiPhase, monthsToLock, reminderText } from "./kpi-calendar";

/** A moment in WIB. */
const wib = (y: number, m: number, d: number, h = 0, min = 0) => Date.UTC(y, m - 1, d, h - 7, min);

describe("monthsToLock", () => {
  it("locks January at the end of 4 February, and never December 2026", () => {
    expect(monthsToLock(wib(2027, 1, 10))).toEqual([]);
    expect(monthsToLock(wib(2027, 2, 4, 23, 59))).toEqual([]);
    expect(monthsToLock(wib(2027, 2, 5))).toEqual(["2027-01"]);
  });
  it("catches up on every month missed", () => {
    expect(monthsToLock(wib(2027, 4, 5))).toEqual(["2027-01", "2027-02", "2027-03"]);
  });
});

describe("dueReminder", () => {
  it("goes out on the 1st and the 3rd from 08.00", () => {
    expect(dueReminder(wib(2027, 2, 1, 7, 59))).toBeNull();
    expect(dueReminder(wib(2027, 2, 1, 8))).toEqual({ month: "2027-01", key: "kpi-reminder:2027-01:1" });
    expect(dueReminder(wib(2027, 2, 3, 7))).toBeNull();
    expect(dueReminder(wib(2027, 2, 3, 8))).toEqual({ month: "2027-01", key: "kpi-reminder:2027-01:3" });
  });
  it("may be a day late, but not past the deadline", () => {
    expect(dueReminder(wib(2027, 2, 2, 20))?.key).toBe("kpi-reminder:2027-01:1");
    expect(dueReminder(wib(2027, 2, 4, 17, 59))?.key).toBe("kpi-reminder:2027-01:3");
    expect(dueReminder(wib(2027, 2, 4, 18))).toBeNull();
    expect(dueReminder(wib(2027, 2, 20))).toBeNull();
  });
});

it("says which month and by when, across a new year", () => {
  expect(addMonths("2026-12", 1)).toBe("2027-01");
  expect(deadlineText("2026-12")).toBe("4 Januari pukul 18.00");
  expect(reminderText("2026-12")).toBe("Angka Desember 2026 sudah bisa dicek. Kalau ada yang salah, minta koreksi paling lambat 4 Januari pukul 18.00.");
});

it("kpiPhase", () => {
  expect(kpiPhase("2026-12", wib(2026, 12, 31, 23))).toBe("running");
  expect(kpiPhase("2026-12", wib(2027, 1, 4, 17, 59))).toBe("open");
  expect(kpiPhase("2026-12", wib(2027, 1, 4, 18))).toBe("closed");
});

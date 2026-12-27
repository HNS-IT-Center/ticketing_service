import { describe, expect, it } from "vitest";
import { hrisLeaveShare, leaveDifferences, matchPeople, readSchedulePage, scheduleRange, shiftHours, type HrisDay, type HrisDayKind } from "./schedule";
import { scaleTarget, targetCutNote, type MonthTarget } from "@/lib/reports/targets";

const user = { id: "h1", name: "BUDI KARYAWAN", email: "Budi@HNS.id", ssoSub: "s1" };
const page = (days: unknown[], meta: object = {}) => ({ data: [{ user, days }], meta: { hasMore: false, total: 1, ...meta } });
const month = (kinds: Partial<Record<HrisDayKind, number>>): HrisDay[] => {
  const all = Object.entries(kinds).flatMap(([k, n]) => Array.from({ length: n as number }, () => k as HrisDayKind));
  return all.map((kind, i) => ({ kind, date: `2027-01-${String(i + 1).padStart(2, "0")}` }));
};

describe("readSchedulePage", () => {
  it("maps every status of the contract, and keeps neither names nor why someone is away", () => {
    const read = readSchedulePage(
      page([
        { date: "2027-01-01", status: "OFF", reason: "HOLIDAY", holiday: "Tahun Baru" },
        { date: "2027-01-02", status: "WORK", reason: null, halfDay: true },
        { date: "2027-01-03", status: "OFF", reason: "WEEKLY_OFF" },
        { date: "2027-01-04", status: "ABSENT", reason: "SICK" },
        { date: "2027-01-05", status: "OFF", reason: "DAY_OFF" },
        { date: "2027-01-06", status: "OFF", reason: "EXITED" },
        { date: "2027-01-07", status: "OFF", reason: "NOT_JOINED" },
      ]),
    );
    expect(read?.people[0].days.map((d) => d.kind)).toEqual(["off", "work", "off", "absent", "off", "exited", "not_joined"]);
    expect(read?.people[0]).toMatchObject({ ssoSub: "s1", email: "budi@hns.id" });
    expect(JSON.stringify(read)).not.toMatch(/BUDI|SICK/);
  });

  it("keeps the hours of a working day, and drops what it cannot read without refusing the page", () => {
    const day = (n: number, over: object) => ({ date: `2027-01-0${n}`, status: "WORK", reason: null, halfDay: false, ...over });
    const read = readSchedulePage(
      page([
        day(1, { shift: { name: " SHIFT PAGI ", start: "08:45", end: "18:00" } }),
        day(2, { shift: { name: "Pagi", start: "08:45", end: "12:00" }, halfDay: true }),
        day(3, { shift: null }),
        day(4, { shift: { name: "X", start: "25:00", end: "18:00" } }),
        day(5, { status: "OFF", reason: "WEEKLY_OFF", shift: { name: "X", start: "08:00", end: "17:00" } }),
      ]),
    );
    expect(read?.people[0].days).toEqual([
      { date: "2027-01-01", kind: "work", shift: { name: "SHIFT PAGI", start: "08:45", end: "18:00" } },
      { date: "2027-01-02", kind: "work", shift: { name: "Pagi", start: "08:45", end: "12:00" }, halfDay: true },
      { date: "2027-01-03", kind: "work" },
      { date: "2027-01-04", kind: "work" },
      { date: "2027-01-05", kind: "off" },
    ]);
    expect(shiftHours({ start: "08:45", end: "18:00" })).toBe("08:45–18:00");
    expect(shiftHours({ start: "15:00", end: "00:00" })).toBe("15:00–00:00 (besok)");
  });

  it("refuses a page that is not the agreed shape", () => {
    for (const bad of [
      null,
      {},
      { data: [], meta: {} },
      page([{ date: "1 Jan", status: "WORK" }]),
      page([{ date: "2027-01-01", status: "HADIR" }]),
      page([{ date: "2027-01-01", status: "WORK" }, { date: "2027-01-01", status: "OFF" }]),
    ]) {
      expect(readSchedulePage(bad)).toBeNull();
    }
  });
});

describe("matchPeople", () => {
  const p = (ssoSub: string | null, email: string | null) => ({ ssoSub, email, days: [] });
  it("uses the SSO subject first, then the exact email", () => {
    const feed = [p("s1", "lain@hns.id"), p(null, "siti@hns.id"), p("s9", "agus@hns.id")];
    const m = matchPeople(
      [
        { id: "budi", email: "budi@hns.id", ssoSub: "s1" },
        { id: "siti", email: " Siti@hns.id ", ssoSub: "s2" },
        { id: "agus", email: "agus@hns.id", ssoSub: null },
        { id: "joko", email: "joko@hns.id", ssoSub: null },
      ],
      feed,
    );
    expect([...m.keys()].sort()).toEqual(["agus", "budi", "siti"]);
    expect(m.get("budi")).toBe(feed[0]);
  });
  it("keeps two SSO subjects apart, and gives nobody to two accounts", () => {
    expect(matchPeople([{ id: "a", email: "x@hns.id", ssoSub: "s1" }], [p("s2", "x@hns.id")]).size).toBe(0);
    const m = matchPeople([{ id: "a", email: "x@hns.id", ssoSub: null }, { id: "b", email: "x@hns.id", ssoSub: null }], [p(null, "x@hns.id")]);
    expect([...m.keys()]).toEqual(["a"]);
  });
});

describe("scheduleRange", () => {
  it("asks for last month too until it is locked, no further back than 31 days", () => {
    expect(scheduleRange(Date.UTC(2027, 1, 4, 5))).toEqual({ from: "2027-01-04", to: "2027-02-28" });
    expect(scheduleRange(Date.UTC(2027, 1, 1, 5))).toEqual({ from: "2027-01-01", to: "2027-02-28" });
    expect(scheduleRange(Date.UTC(2027, 1, 6, 5))).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    // Late in the month, two weeks ahead reach into the next one.
    expect(scheduleRange(Date.UTC(2027, 0, 27, 5))).toEqual({ from: "2027-01-01", to: "2027-02-10" });
    // 31 Jan 23:00 UTC is 1 February in WIB.
    expect(scheduleRange(Date.UTC(2027, 0, 31, 23))).toEqual({ from: "2027-01-01", to: "2027-02-28" });
  });
});

describe("hrisLeaveShare — the shared rule", () => {
  it("only absence reduces the target", () => {
    expect(hrisLeaveShare(month({ work: 25, off: 6 }), "2027-01")).toEqual({ scheduled: 25, leave: 0, factor: 1 });
    expect(hrisLeaveShare(month({ work: 20, absent: 5, off: 6 }), "2027-01")).toEqual({ scheduled: 25, leave: 5, factor: 0.8 });
  });
  it("holds someone who left to the days before that", () => {
    const s = hrisLeaveShare([...month({ work: 12, off: 3, absent: 0, exited: 16 })], "2027-01");
    expect(s).toMatchObject({ leave: 0, partialMonth: true });
    expect(s.factor).toBeCloseTo(15 / 31);
    const target: MonthTarget = { jobs: null, revenue: null, points: 124, source: "default", since: "2027-01" };
    const scaled = scaleTarget(target, s);
    expect(scaled).toMatchObject({ points: 60, leaveDays: 0, partialMonth: true });
    expect(targetCutNote(scaled)).toBe("masuk/keluar di tengah bulan");
  });
  it("leaves the target whole without data, and ignores other months", () => {
    expect(hrisLeaveShare([], "2027-01").factor).toBe(1);
    expect(hrisLeaveShare([{ date: "2027-02-01", kind: "absent" }], "2027-01").leave).toBe(0);
  });
});

it("leaveDifferences names the days each side has alone", () => {
  const days: HrisDay[] = [
    { date: "2027-01-04", kind: "absent" },
    { date: "2027-01-05", kind: "absent" },
    { date: "2027-01-06", kind: "work" },
    { date: "2027-01-10", kind: "off" },
  ];
  expect(leaveDifferences(["2027-01-04", "2027-01-06", "2027-01-10"], days)).toEqual({ onlyHere: ["2027-01-06"], onlyHris: ["2027-01-05"] });
});

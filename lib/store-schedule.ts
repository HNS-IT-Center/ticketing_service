/**
 * The kepala toko's week view of their technicians' schedule: who is in, on
 * which shift, who is on leave and who covers whom. Pure; days are WIB keys
 * ("YYYY-MM-DD"), and a stored @db.Date reads as its UTC date.
 */
import { shiftHours, type HrisDay } from "@/lib/hris/schedule";
import { wibDayKey } from "@/lib/store-dashboard";

export type ScheduleCell =
  /** `hours`, `name` and `halfDay` only from HRIS. */
  | { kind: "shift"; shift: string | null; covers?: string[]; hours?: string; name?: string | null; halfDay?: boolean }
  /** `by`: the fixed replacement's name, null = none set, absent = not looked up. */
  | { kind: "off"; by?: string | null }
  | { kind: "leave"; reason: string | null }
  /** Before they joined or after they left, says HRIS. */
  | { kind: "inactive" }
  | { kind: "covered"; by: string }
  | { kind: "covering"; for: string; shift: string | null }
  | { kind: "unset" };

export type ScheduleTechnician = {
  id: string;
  name: string;
  shift: string | null;
  workDays: string[] | null;
};

export type ScheduleOverride = { originalId: string; overrideId: string; day: string; shift: string | null };
export type ScheduleLeave = { technicianId: string; day: string; reason: string | null };

/**
 * Libur tetap (lib/day-off.ts): who covers a technician on their days off,
 * and whom a technician covers on a given day.
 */
export type ScheduleCover = {
  replacementOf: (technicianId: string) => string | null;
  coveringOn: (technicianId: string, day: string) => string[];
};

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_NAMES = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];
const DAY_MS = 24 * 3600_000;

/** Monday of the week holding `day`, and the seven days from it. */
export function weekOf(day: string): { monday: string; days: string[] } {
  const t = Date.parse(`${day}T00:00:00Z`);
  const weekday = (new Date(t).getUTCDay() + 6) % 7;
  const monday = new Date(t - weekday * DAY_MS).toISOString().slice(0, 10);
  const days = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${monday}T00:00:00Z`) + i * DAY_MS).toISOString().slice(0, 10));
  return { monday, days };
}

/** The week asked for in `?week=`, else this week (in WIB). */
export function resolveWeek(param: string | undefined, now: number) {
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(param ?? "") && !Number.isNaN(Date.parse(`${param}T00:00:00Z`));
  return weekOf(ok ? (param as string) : wibDayKey(now));
}

export function shiftDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

export function dayHeading(day: string): { name: string; date: string } {
  const d = new Date(`${day}T00:00:00Z`);
  return { name: DAY_NAMES[d.getUTCDay()], date: `${d.getUTCDate()}/${d.getUTCMonth() + 1}` };
}

export function shiftLabel(shift: string | null): string {
  return shift === "morning" ? "Pagi" : shift === "noon" ? "Siang" : "Masuk";
}

/** One technician's day. Leave wins, then a swap, then the weekly pattern. */
export function scheduleCell(
  tech: ScheduleTechnician,
  day: string,
  leaves: readonly ScheduleLeave[],
  overrides: readonly ScheduleOverride[],
  nameOf: (id: string) => string,
  dayOff?: ScheduleCover,
): ScheduleCell {
  const leave = leaves.find((l) => l.technicianId === tech.id && l.day === day);
  if (leave) return { kind: "leave", reason: leave.reason };
  const away = overrides.find((o) => o.originalId === tech.id && o.day === day);
  if (away) return { kind: "covered", by: nameOf(away.overrideId) };
  const cover = overrides.find((o) => o.overrideId === tech.id && o.day === day);
  if (cover) return { kind: "covering", for: nameOf(cover.originalId), shift: cover.shift };
  // Covering a colleague's day off shows even when this technician's own
  // pattern is not set yet: the cover is known, the rest of the week is not.
  const covers = dayOff?.coveringOn(tech.id, day) ?? [];
  if (!tech.workDays || tech.workDays.length === 0) return covers.length ? { kind: "shift", shift: tech.shift, covers } : { kind: "unset" };
  const weekday = WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()];
  if (!tech.workDays.includes(weekday)) return dayOff ? { kind: "off", by: dayOff.replacementOf(tech.id) } : { kind: "off" };
  return covers.length ? { kind: "shift", shift: tech.shift, covers } : { kind: "shift", shift: tech.shift };
}

// ── The schedule set in HRIS ───────────────────────────────────────────────

/**
 * Where a day comes from (owner, 2026-12-27): HRIS wherever it has given that
 * day; this app's own schedule only where it never has, and marked as such.
 */
export type DaySource = "hris" | "local";
export type ResolvedCell = { cell: ScheduleCell; source: DaySource };

/** Replaces the whole local day, its leave and swaps included. Who covers whom is not in HRIS, so that stays from here. */
export function resolveCell(local: ScheduleCell, day: HrisDay | undefined, cover?: { by?: string | null; covers?: string[] }): ResolvedCell {
  if (!day) return { cell: local, source: "local" };
  return { cell: hrisCell(day, cover), source: "hris" };
}

function hrisCell(day: HrisDay, cover?: { by?: string | null; covers?: string[] }): ScheduleCell {
  switch (day.kind) {
    case "work":
      return {
        kind: "shift",
        shift: null,
        ...(day.shift ? { hours: shiftHours(day.shift), name: day.shift.name } : {}),
        ...(day.halfDay ? { halfDay: true } : {}),
        ...(cover?.covers?.length ? { covers: cover.covers } : {}),
      };
    case "off":
      return cover && "by" in cover ? { kind: "off", by: cover.by } : { kind: "off" };
    case "absent":
      return { kind: "leave", reason: null };
    case "exited":
    case "not_joined":
      return { kind: "inactive" };
    default: {
      const _exhaustive: never = day.kind;
      return _exhaustive;
    }
  }
}

/** A cell in words: one line, and a smaller one under it. */
export function cellText(c: ScheduleCell): { main: string; sub?: string } {
  switch (c.kind) {
    case "shift": {
      const sub = [c.halfDay ? "½ hari" : null, c.name, c.covers?.length ? `ganti ${c.covers.join(", ")}` : null].filter(Boolean).join(" · ");
      return { main: c.hours ?? shiftLabel(c.shift), sub: sub || undefined };
    }
    case "covering":
      return { main: shiftLabel(c.shift), sub: `gantikan ${c.for}` };
    case "covered":
      return { main: "Digantikan", sub: c.by };
    case "leave":
      return { main: "Cuti / izin", sub: c.reason ?? undefined };
    case "inactive":
      return { main: "Tidak aktif" };
    case "off":
      return { main: "Libur", sub: c.by ? `diganti ${c.by}` : c.by === null ? "tanpa pengganti" : undefined };
    case "unset":
      return { main: "—" };
  }
}

/** Whether someone is at work in this cell; null when nothing says. */
export function isAtWork(c: ScheduleCell): boolean | null {
  return c.kind === "unset" ? null : c.kind === "shift" || c.kind === "covering";
}

/** Why someone is not in, short enough to put after their name; null when they are in or nothing says. */
export function awayLabel(c: ScheduleCell): string | null {
  if (isAtWork(c) !== false) return null;
  return c.kind === "off" ? "libur" : "tidak masuk";
}

// ── Beda jadwal dengan HRIS ────────────────────────────────────────────────

export type DayComparison = { technicianId: string; name: string; day: string; local: ScheduleCell; hris: HrisDay | undefined };
export type ScheduleDifference = { technicianId: string; name: string; local: string; hris: string; days: string[] };

/**
 * The days the two schedules disagree on: in against not in, or morning
 * against noon. Hours are not compared — this app never held them exactly (its
 * forms name different ones for the same shift). The same difference on several
 * days is one row, so a wrong weekly pattern reads as one thing to settle.
 */
export function scheduleDifferences(rows: readonly DayComparison[]): ScheduleDifference[] {
  const out = new Map<string, ScheduleDifference>();
  for (const r of rows) {
    if (!r.hris) continue;
    const here = isAtWork(r.local);
    if (here === null) continue;
    const theirs = hrisCell(r.hris);
    if (here === isAtWork(theirs)) {
      if (!here || r.hris.halfDay || !r.hris.shift) continue;
      const own = r.local.kind === "shift" || r.local.kind === "covering" ? r.local.shift : null;
      if (!own || own === (r.hris.shift.start < "12:00" ? "morning" : "noon")) continue;
    }
    // The local leave's reason stays out: it is nobody's business on this page.
    const local = r.local.kind === "leave" ? "Cuti / izin" : r.local.kind === "covered" ? "Digantikan" : cellText(r.local).main;
    const t = cellText(theirs);
    const hris = isAtWork(theirs) ? (t.main === "Masuk" ? t.main : `Masuk ${t.main}`) : t.main;
    const key = JSON.stringify([r.technicianId, local, hris]);
    const row = out.get(key) ?? { technicianId: r.technicianId, name: r.name, local, hris, days: [] };
    row.days.push(r.day);
    out.set(key, row);
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, "id") || a.days[0].localeCompare(b.days[0]));
}

/**
 * The monthly KPI calendar (owner, 2026-12-26). A month's figures may be
 * corrected until the 4th of the next month at 18.00 WIB; at the end of that
 * day this app locks them, minutes after Web Data's closing pull (23.50), and
 * HRIS locks its KPI on the 5th. Pure: the clock is an argument.
 */
import { currentMonth, monthLabel, monthRange } from "@/lib/reports/parts";

/** Months before this one are never locked here: December 2026 is locked by HRIS alone. */
export const FIRST_LOCKED_MONTH = "2027-01";

/**
 * A ticket made before 1 January 2027 (WIB) stays in this month however late
 * it is finished; the new year counts only tickets made in it (owner,
 * 2027-01-02). Every other month goes by when the ticket was first finished.
 * All of them land here, so October and November do not move.
 */
export const CARRY_MONTH = "2026-12";

/** Said beside the figures of the two months it touches. */
export function carryNote(month: string): string | null {
  if (month === CARRY_MONTH) return "Tiket yang dibuat sebelum 1 Januari 2027 tetap dihitung di bulan ini, walaupun selesainya di tahun 2027.";
  if (month === addMonths(CARRY_MONTH, 1)) return "Tiket yang dibuat sebelum 1 Januari 2027 dihitung di Desember 2026, bukan di bulan ini.";
  return null;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

/** An hour of a day in the month AFTER `month`, WIB. */
function nextMonthAt(month: string, day: number, hour: number): number {
  const range = monthRange(month);
  if (!range) throw new Error(`Bad month: ${month}`);
  return range.end.getTime() + (day - 1) * DAY + hour * HOUR;
}

/** Corrections are asked for by this moment: the 4th, 18.00 WIB. */
export const correctionDeadline = (month: string) => nextMonthAt(month, 4, 18);
/** The figures stop moving here: the end of the 4th. */
export const lockTime = (month: string) => nextMonthAt(month, 5, 0);

export const canBeLocked = (month: string) => month >= FIRST_LOCKED_MONTH;

/** Every month whose lock time has passed, oldest first. */
export function monthsToLock(now: number): string[] {
  const out: string[] = [];
  for (let m = FIRST_LOCKED_MONTH; m < currentMonth(now); m = addMonths(m, 1)) if (lockTime(m) <= now) out.push(m);
  return out;
}

/** "Desember 2026". */
export function monthName(month: string): string {
  return new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" }).format(Date.parse(`${month}-01T00:00:00Z`));
}

/** "4 Januari pukul 18.00". */
export function deadlineText(month: string): string {
  const next = addMonths(month, 1);
  const name = new Intl.DateTimeFormat("id-ID", { month: "long", timeZone: "UTC" }).format(Date.parse(`${next}-01T00:00:00Z`));
  return `4 ${name} pukul 18.00`;
}

export type KpiPhase = "running" | "open" | "closed";
/** Still running, over but open for correction, or past the deadline. */
export function kpiPhase(month: string, now: number): KpiPhase {
  if (month >= currentMonth(now)) return "running";
  return now < correctionDeadline(month) ? "open" : "closed";
}

/**
 * The reminder due now, if any: on the 1st and the 3rd from 08.00 WIB, about
 * last month. Each may still go out the next day, for a server that was down
 * at the hour, but never after the correction deadline.
 */
export function dueReminder(now: number): { month: string; key: string } | null {
  const month = addMonths(currentMonth(now), -1);
  for (const day of [3, 1]) {
    const from = nextMonthAt(month, day, 8);
    if (now >= from && now < Math.min(nextMonthAt(month, day + 2, 0), correctionDeadline(month))) {
      return { month, key: `kpi-reminder:${month}:${day}` };
    }
  }
  return null;
}

export function reminderText(month: string): string {
  return `Angka ${monthName(month)} sudah bisa dicek. Kalau ada yang salah, minta koreksi paling lambat ${deadlineText(month)}.`;
}

/** The two months a technician may look at: this one and the one before. */
export function selectableMonths(now: number): { month: string; label: string }[] {
  const current = currentMonth(now);
  return [current, addMonths(current, -1)].map((month) => ({ month, label: monthLabel(month) }));
}

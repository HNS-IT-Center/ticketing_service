import "server-only";
import { db } from "@/lib/db";
import { coveringOn, readWorkDays } from "@/lib/day-off";
import { loadCoverRules } from "@/lib/day-off-server";
import { loadHrisDaysBetween, loadHrisSyncState } from "@/lib/hris/schedule-sync";
import type { HrisDay } from "@/lib/hris/schedule";
import { wibDayKey } from "@/lib/store-dashboard";
import { awayLabel, resolveCell, scheduleCell, type ResolvedCell, type ScheduleCell } from "@/lib/store-schedule";

/**
 * The one reader of "who is in on which day" (owner, 2026-12-27): HRIS where it
 * has given the day, this app's own schedule where it never has. Every page
 * showing or counting working days goes through here.
 */
export type ScheduledTechnician = { id: string; name: string; shift: string | null; work_days: unknown };
export type Schedule = {
  resolved: (technicianId: string, day: string) => ResolvedCell;
  /** The day as this app alone has it. */
  local: (technicianId: string, day: string) => ScheduleCell;
  hris: (technicianId: string, day: string) => HrisDay | undefined;
  /** HRIS has been read at least once, so a local day is the exception worth marking. */
  hrisInUse: boolean;
};

const at = (day: string) => new Date(`${day}T00:00:00Z`);
const UNSET: ScheduleCell = { kind: "unset" };

/** `days`: WIB keys in order. */
export async function loadSchedule(technicians: readonly ScheduledTechnician[], days: readonly string[]): Promise<Schedule> {
  const ids = technicians.map((t) => t.id);
  if (ids.length === 0 || days.length === 0) {
    return { resolved: () => ({ cell: UNSET, source: "local" }), local: () => UNSET, hris: () => undefined, hrisInUse: false };
  }
  const range = { gte: at(days[0]), lte: at(days[days.length - 1]) };
  const [leaves, overrides, rules, state] = await Promise.all([
    db.technicianLeave.findMany({ where: { technician_id: { in: ids }, date: range }, select: { technician_id: true, date: true, reason: true } }),
    db.shiftOverride.findMany({
      where: { date: range, OR: [{ original_tech_id: { in: ids } }, { override_tech_id: { in: ids } }] },
      select: {
        original_tech_id: true,
        override_tech_id: true,
        date: true,
        shift: true,
        original_tech: { select: { name: true } },
        override_tech: { select: { name: true } },
      },
    }),
    loadCoverRules(ids),
    loadHrisSyncState(),
  ]);
  // Colleagues on either side of a cover too: whether they are off decides it.
  const feed = await loadHrisDaysBetween([...new Set([...ids, ...rules.flatMap((r) => [r.technicianId, r.replacementId])])], range.gte, range.lte);
  const byDay = new Map([...feed].map(([id, list]) => [id, new Map(list.map((d) => [d.date, d]))]));
  const hris = (id: string, day: string) => byDay.get(id)?.get(day);

  const names = new Map(technicians.map((t) => [t.id, t.name]));
  for (const o of overrides) {
    names.set(o.original_tech_id, o.original_tech.name);
    names.set(o.override_tech_id, o.override_tech.name);
  }
  const nameOf = (id: string) => names.get(id) ?? "teknisi lain";
  const key = (d: Date) => d.toISOString().slice(0, 10);
  const leaveRows = leaves.map((l) => ({ technicianId: l.technician_id, day: key(l.date), reason: l.reason }));
  const overrideRows = overrides.map((o) => ({ originalId: o.original_tech_id, overrideId: o.override_tech_id, day: key(o.date), shift: o.shift }));

  const offInHris = (id: string, day: string) => {
    const d = hris(id, day);
    return d ? d.kind === "off" : undefined;
  };
  const ruleOf = new Map(rules.map((r) => [r.technicianId, r]));
  const covers = (id: string, day: string) => coveringOn(id, day, rules, offInHris).map((r) => r.technicianName);
  const cover = { replacementOf: (id: string) => ruleOf.get(id)?.replacementName ?? null, coveringOn: covers };
  const people = new Map(technicians.map((t) => [t.id, { id: t.id, name: t.name, shift: t.shift, workDays: readWorkDays(t.work_days) as string[] | null }]));

  const local = (id: string, day: string): ScheduleCell => {
    const tech = people.get(id);
    return tech ? scheduleCell(tech, day, leaveRows, overrideRows, nameOf, cover) : UNSET;
  };
  const resolved = (id: string, day: string): ResolvedCell => {
    const rule = ruleOf.get(id);
    const theirs = rule ? hris(rule.replacementId, day) : undefined;
    // A replacement who is not in either (a public holiday, say) covers nobody.
    const by = !rule ? { by: null } : theirs && theirs.kind !== "work" ? {} : { by: rule.replacementName ?? null };
    return resolveCell(local(id, day), hris(id, day), { ...by, covers: covers(id, day) });
  };
  return { resolved, local, hris, hrisInUse: Boolean(state?.last_success_at) };
}

/**
 * Technicians not in today, with a short word for it ("libur" / "tidak masuk").
 * A prompt beside a name when a ticket is assigned; it refuses nothing, because
 * people do come in on a day off (owner, 2026-12-27).
 */
export async function loadAwayToday(now: number): Promise<Record<string, string>> {
  const today = wibDayKey(now);
  const technicians = await db.user.findMany({
    where: { role: "Technician", is_active: true },
    select: { id: true, name: true, shift: true, work_days: true },
  });
  const schedule = await loadSchedule(technicians, [today]);
  return Object.fromEntries(
    technicians.flatMap((t) => {
      const label = awayLabel(schedule.resolved(t.id, today).cell);
      return label ? [[t.id, label] as const] : [];
    }),
  );
}

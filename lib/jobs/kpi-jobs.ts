import "server-only";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { loadLeaveFactors } from "@/lib/day-off-server";
import { loadTargetSource } from "@/lib/reports/technicians-data";
import { loadTargetRows } from "@/lib/reports/targets-data";
import { dueReminder, monthsToLock, reminderText } from "@/lib/hris/kpi-calendar";
import type { FrozenMonth } from "@/lib/hris/freeze-server";
import { syncHrisSchedule, syncHrisScheduleIfDue, isHrisConfigured } from "@/lib/hris/schedule-sync";

/**
 * What runs on the clock (instrumentation.ts ticks it every few minutes):
 * the hourly HRIS schedule pull, locking last month, and the reminders to
 * check it. Each is safe to run again at any time, and from two servers at
 * once during a deploy.
 */

const isDuplicate = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** Lock a month as its figures stand. False when it was locked already. */
export async function freezeMonth(month: string, now: number): Promise<boolean> {
  const [source, targetRows] = await Promise.all([loadTargetSource(month), loadTargetRows(month)]);
  if (!source) return false;
  const leave = await loadLeaveFactors(source.technicians.map((t) => t.id), month);
  const data: FrozenMonth = { v: 1, ...source, targetRows, leave: Object.fromEntries(leave) };
  try {
    await db.kpiMonthFreeze.create({ data: { month, frozen_at: new Date(now), data: data as unknown as Prisma.InputJsonValue } });
    return true;
  } catch (e) {
    if (isDuplicate(e)) return false;
    throw e;
  }
}

export async function lockDueMonths(now: number): Promise<string[]> {
  const due = monthsToLock(now);
  if (due.length === 0) return [];
  const done = new Set((await db.kpiMonthFreeze.findMany({ where: { month: { in: due } }, select: { month: true } })).map((r) => r.month));
  const pending = due.filter((m) => !done.has(m));
  if (pending.length === 0) return [];
  // One last look at HRIS; if it is down, the last stored copy is what is locked.
  if (isHrisConfigured()) await syncHrisSchedule(now);
  const locked: string[] = [];
  for (const m of pending) if (await freezeMonth(m, now)) locked.push(m);
  return locked;
}

/** Tell every active technician to check last month, once per reminder. Returns how many were told. */
export async function sendDueReminder(now: number): Promise<number> {
  const due = dueReminder(now);
  if (!due) return 0;
  if (await db.jobRun.findUnique({ where: { key: due.key } })) return 0;
  const people = await db.user.findMany({ where: { role: "Technician", is_active: true }, select: { id: true } });
  try {
    // The key first: a second server stops here and sends nothing.
    await db.$transaction([
      db.jobRun.create({ data: { key: due.key, ran_at: new Date(now) } }),
      db.notification.createMany({
        data: people.map((p) => ({ user_id: p.id, type: "kpi_check" as const, reference_id: due.month, message: reminderText(due.month) })),
      }),
    ]);
    return people.length;
  } catch (e) {
    if (isDuplicate(e)) return 0;
    throw e;
  }
}

/** One tick. A job that fails is logged and tried again on the next one; it never stops the others. */
export async function runKpiJobs(now: number): Promise<void> {
  const jobs: [string, () => Promise<unknown>][] = [
    ["hris-schedule", () => syncHrisScheduleIfDue(now)],
    ["kpi-lock", () => lockDueMonths(now)],
    ["kpi-reminder", () => sendDueReminder(now)],
  ];
  for (const [name, run] of jobs) {
    try {
      await run();
    } catch (err) {
      console.error(`[JOB ${name}]`, err instanceof Error ? err.message : err);
    }
  }
}

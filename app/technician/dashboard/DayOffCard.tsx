import { CalendarClock, CalendarOff, UserCheck } from "lucide-react";
import { db } from "@/lib/db";
import { daysOffOf, listDays, readWorkDays, WEEKDAY_SHORT, weekdayOf } from "@/lib/day-off";
import { SCHEDULE_DAYS_AHEAD } from "@/lib/hris/schedule";
import { loadSchedule } from "@/lib/schedule-server";
import { wibDayKey } from "@/lib/store-dashboard";
import { awayLabel, cellText, isAtWork, shiftDays, type ScheduleCell } from "@/lib/store-schedule";

/**
 * The technician's own day and coming days off from HRIS — or, until HRIS has
 * given today, their libur tetap here — and whom they cover today. Worked out on
 * read, so the replacement sees it the moment the day starts — the app has no
 * scheduled job to send a morning notice. Renders nothing when there is
 * nothing to say.
 */
export default async function DayOffCard({ userId }: { userId: string }) {
  // eslint-disable-next-line react-hooks/purity -- server component, read once
  const today = wibDayKey(Date.now());
  const days = Array.from({ length: SCHEDULE_DAYS_AHEAD + 1 }, (_, i) => shiftDays(today, i));
  const me = await db.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      shift: true,
      work_days: true,
      day_off_rule: { select: { replacement: { select: { name: true, is_active: true } } } },
    },
  });
  if (!me) return null;
  const schedule = await loadSchedule([me], days);
  const now = schedule.resolved(userId, today);
  const fromHris = now.source === "hris";
  const daysOff = daysOffOf(readWorkDays(me.work_days));
  const covering = now.cell.kind === "shift" ? (now.cell.covers ?? []) : [];
  if (!fromHris && !daysOff && covering.length === 0) return null;
  const next = days.slice(1).filter((d) => schedule.hris(userId, d) && isAtWork(schedule.resolved(userId, d).cell) === false);
  const replacement = me.day_off_rule?.replacement?.is_active ? me.day_off_rule.replacement.name : null;
  const offToday = daysOff?.includes(weekdayOf(today)) ?? false;

  return (
    <section aria-label="Jadwal libur" className="flex flex-col gap-2">
      {covering.length > 0 && (
        <p className="flex items-center gap-2 rounded-lg border border-tone-green-border bg-tone-green-bg px-4 py-3 text-sm font-semibold text-tone-green-fg">
          <UserCheck aria-hidden className="size-4 shrink-0" /> Hari ini kamu menggantikan {listNames(covering)} (libur).
        </p>
      )}
      {fromHris && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-tone-blue-border bg-tone-blue-bg px-4 py-3 text-sm text-tone-blue-fg">
          <CalendarClock aria-hidden className="size-4 shrink-0" />
          <span>
            Jadwal hari ini: <strong>{todayWords(now.cell)}</strong>.
            {next.length > 0 && ` Tidak masuk berikutnya: ${next.slice(0, 3).map(shortDay).join(", ")}.`}
            {replacement && ` Pengganti tetap: ${replacement}.`}
          </span>
        </p>
      )}
      {!fromHris && daysOff && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-tone-blue-border bg-tone-blue-bg px-4 py-3 text-sm text-tone-blue-fg">
          <CalendarOff aria-hidden className="size-4 shrink-0" />
          <span>
            Libur tetap: setiap <strong>{listDays(daysOff)}</strong>
            {replacement ? `, digantikan ${replacement}` : ", tanpa pengganti tetap"}.
            {offToday && " Hari ini jadwal liburmu."}
            {schedule.hrisInUse && " (jadwal lokal, belum ada di HRIS)"}
          </span>
        </p>
      )}
    </section>
  );
}

function todayWords(c: ScheduleCell): string {
  if (awayLabel(c)) return cellText(c).main.toLowerCase();
  const t = cellText(c);
  if (c.kind !== "shift") return t.main;
  return [t.main, c.name, c.halfDay ? "setengah hari" : null].filter(Boolean).join(" · ");
}

function shortDay(day: string): string {
  return `${WEEKDAY_SHORT[weekdayOf(day)]} ${Number(day.slice(8))}/${Number(day.slice(5, 7))}`;
}

function listNames(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

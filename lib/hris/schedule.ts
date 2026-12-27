/**
 * Reading the HRIS schedule API (GET /api/v1/schedule, contract version 1 in
 * the HRIS repo: docs/perencanaan/HRIS-API-JADWAL.md), and what a month of it
 * does to a target. Pure: no network, no database, no clock.
 *
 * Owner, 2026-12-26: from KPI January 2027 leave comes from HRIS, with one
 * rule shared by every app:
 *   - ABSENT (leave, sick, permission) reduces the target;
 *   - WEEKLY_OFF, DAY_OFF and HOLIDAY do not — they are not working days;
 *   - half a day counts as a full day at work;
 *   - someone who leaves during the month is held to the days before that.
 */
import type { LeaveShare } from "@/lib/reports/targets";

export type HrisDayKind = "work" | "off" | "absent" | "exited" | "not_joined";
/** WIB hours "HH:mm"; an end at or before the start is the next day. */
export type HrisShift = { name: string | null; start: string; end: string };
/** `shift` only on a working day, and absent when HR has not set one. */
export type HrisDay = { date: string; kind: HrisDayKind; shift?: HrisShift; halfDay?: boolean };
/** Someone in the feed. Their name and the kind of absence are dropped on arrival. */
export type HrisPerson = { ssoSub: string | null; email: string | null; days: HrisDay[] };

const KINDS: readonly HrisDayKind[] = ["work", "off", "absent", "exited", "not_joined"];
/** A stored value, made safe. */
export function readKind(v: string): HrisDayKind | null {
  return (KINDS as readonly string[]).includes(v) ? (v as HrisDayKind) : null;
}

function dayKind(status: unknown, reason: unknown): HrisDayKind | null {
  switch (status) {
    case "WORK":
      return "work";
    case "ABSENT":
      return "absent";
    case "OFF":
      return reason === "EXITED" ? "exited" : reason === "NOT_JOINED" ? "not_joined" : "off";
    default:
      return null;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * A working day's hours. Hours that cannot be read are left out instead of
 * refusing the page: the kind of day decides the KPI, the hours are for display.
 */
function readShift(v: unknown): HrisShift | undefined {
  if (!isRecord(v) || typeof v.start !== "string" || typeof v.end !== "string") return undefined;
  if (!HHMM.test(v.start) || !HHMM.test(v.end)) return undefined;
  return { name: text(v.name)?.slice(0, 100) ?? null, start: v.start, end: v.end };
}

/** "08:45–18:00"; "15:00–00:00 (besok)" when it ends the next day. */
export function shiftHours(s: { start: string; end: string }): string {
  return `${s.start}–${s.end}${s.end <= s.start ? " (besok)" : ""}`;
}

export type SchedulePage = { people: HrisPerson[]; hasMore: boolean; total: number };

/** One page of the answer, or null when it is not the shape agreed: a page is taken whole or not at all. */
export function readSchedulePage(body: unknown): SchedulePage | null {
  if (!isRecord(body) || !Array.isArray(body.data) || !isRecord(body.meta)) return null;
  const { hasMore, total } = body.meta;
  if (typeof hasMore !== "boolean" || typeof total !== "number") return null;
  const people: HrisPerson[] = [];
  for (const row of body.data) {
    if (!isRecord(row) || !isRecord(row.user) || !Array.isArray(row.days)) return null;
    const days: HrisDay[] = [];
    const seen = new Set<string>();
    for (const d of row.days) {
      if (!isRecord(d) || typeof d.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return null;
      const kind = dayKind(d.status, d.reason);
      if (!kind || seen.has(d.date)) return null;
      seen.add(d.date);
      const shift = kind === "work" ? readShift(d.shift) : undefined;
      days.push({ date: d.date, kind, ...(shift ? { shift } : {}), ...(kind === "work" && d.halfDay === true ? { halfDay: true } : {}) });
    }
    people.push({ ssoSub: text(row.user.ssoSub), email: text(row.user.email)?.toLowerCase() ?? null, days });
  }
  return { people, hasMore, total };
}

export type LocalPerson = { id: string; email: string; ssoSub: string | null };

/**
 * Who is who: the SSO subject first, then the exact work email. Never by name.
 * Two different SSO subjects are two different people, whatever the email says,
 * and nobody in HRIS is given to two accounts here.
 */
export function matchPeople(local: readonly LocalPerson[], feed: readonly HrisPerson[]): Map<string, HrisPerson> {
  const out = new Map<string, HrisPerson>();
  const taken = new Set<HrisPerson>();
  const take = (id: string, person: HrisPerson | undefined) => {
    if (!person || taken.has(person)) return;
    taken.add(person);
    out.set(id, person);
  };
  for (const u of local) if (u.ssoSub) take(u.id, feed.find((p) => p.ssoSub === u.ssoSub));
  for (const u of local) {
    if (out.has(u.id)) continue;
    const email = u.email.trim().toLowerCase();
    take(u.id, feed.find((p) => p.email === email && !(p.ssoSub && u.ssoSub && p.ssoSub !== u.ssoSub)));
  }
  return out;
}

const DAY_MS = 86_400_000;
const WIB_OFFSET_MS = 7 * 3_600_000;
const key = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** HRIS serves at most this many days back. */
export const HRIS_MAX_DAYS_BACK = 31;
/** The schedule pages look at least this far ahead. */
export const SCHEDULE_DAYS_AHEAD = 14;

/**
 * What to ask for: this month to its end (and at least two weeks ahead), plus last month while it can still
 * change (until it is locked on the 5th) — as far back as HRIS allows. Days
 * already stored and no longer served stay as they were.
 */
export function scheduleRange(now: number): { from: string; to: string } {
  const wib = new Date(now + WIB_OFFSET_MS);
  const [y, m, d] = [wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate()];
  const start = Date.UTC(y, d <= 5 ? m - 1 : m, 1);
  const oldest = Date.UTC(y, m, d) - HRIS_MAX_DAYS_BACK * DAY_MS;
  return { from: key(Math.max(start, oldest)), to: key(Math.max(Date.UTC(y, m + 1, 0), Date.UTC(y, m, d + SCHEDULE_DAYS_AHEAD))) };
}

/** The share of a month's target that applies, by the shared rule above. */
export function hrisLeaveShare(days: readonly HrisDay[], month: string): LeaveShare {
  const mine = days.filter((d) => d.date.startsWith(`${month}-`));
  const count = (k: HrisDayKind) => mine.filter((d) => d.kind === k).length;
  const outside = count("exited") + count("not_joined");
  const leave = count("absent");
  const scheduled = count("work") + leave;
  const present = scheduled ? (scheduled - leave) / scheduled : 1;
  const employed = mine.length ? (mine.length - outside) / mine.length : 1;
  return { scheduled, leave, factor: present * employed, ...(outside > 0 ? { partialMonth: true } : {}) };
}

/**
 * Where the two records of leave disagree. Leave noted here on a day HRIS has
 * as a day off changes nothing, so it is not a difference.
 */
export function leaveDifferences(ticketingLeave: readonly string[], days: readonly HrisDay[]): { onlyHere: string[]; onlyHris: string[] } {
  const kinds = new Map(days.map((d) => [d.date, d.kind]));
  const here = new Set(ticketingLeave);
  return {
    onlyHere: [...here].filter((d) => kinds.get(d) === "work").sort(),
    onlyHris: days.filter((d) => d.kind === "absent" && !here.has(d.date)).map((d) => d.date).sort(),
  };
}

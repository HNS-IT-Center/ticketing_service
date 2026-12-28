/**
 * GET /api/v1/technician-daily — what data.hnsitcenter.id reads for its Report
 * Harian (owner, 2026-12-28): per technician, per WIB day, the tickets they
 * worked on that day and what they did to each.
 *
 * What counts is read from TicketStatusLog alone, because it is the only log
 * that says WHO did it: TicketTimeLog has no actor, and a ticket's
 * `technician_id` is whoever holds it now, not whoever worked on it that day.
 * Every START / PAUSE / RESUME is written together with a status log
 * (`updateTicketStatusAction`), so the time log only settles which of the two
 * an `on_progress → on_progress` row is.
 *
 * Left out on purpose: taking a ticket in, handing the unit back, assignment
 * changes and photo uploads (not repair work), and everything written by
 * another role — the RMA desk closing a claim weeks later is not a day's work
 * of the technician (see lib/kpi.ts).
 *
 * Never in a row: technician names, customer names, phones, addresses, notes,
 * pause reasons (free text), prices.
 *
 * Pure: the clock and every row come in as arguments.
 */

/** Stores run on WIB (UTC+7). */
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;

/** The longest range of one request, both ends included. */
export const DAILY_MAX_DAYS = 62;

export type DailyRange = { from: string; to: string; start: Date; end: Date };

/** The WIB day of an instant, "YYYY-MM-DD". */
export function wibDayOf(at: Date | number): string {
  return new Date((typeof at === "number" ? at : at.getTime()) + WIB_OFFSET_MS).toISOString().slice(0, 10);
}

/** Midnight UTC of a real calendar date, or null ("2026-02-30" is not one). */
function parseDay(raw: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const t = Date.parse(`${raw}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== raw ? null : t;
}

/** `from` and `to` are both required WIB days, in order, not after today, at most DAILY_MAX_DAYS. */
export function parseDailyRange(
  rawFrom: string | null,
  rawTo: string | null,
  now: number,
): { ok: true; value: DailyRange } | { ok: false; error: string } {
  if (!rawFrom || !rawTo) return { ok: false, error: "Parameter from dan to wajib, format YYYY-MM-DD." };
  const from = rawFrom.trim();
  const to = rawTo.trim();
  const a = parseDay(from);
  const b = parseDay(to);
  if (a === null || b === null) return { ok: false, error: "Parameter from dan to harus tanggal berformat YYYY-MM-DD, misalnya 2026-12-28." };
  if (a > b) return { ok: false, error: "Parameter from tidak boleh setelah to." };
  const today = wibDayOf(now);
  if (to > today) return { ok: false, error: `Tanggal ${to} belum berjalan (hari ini ${today}).` };
  if ((b - a) / DAY_MS + 1 > DAILY_MAX_DAYS) return { ok: false, error: `Rentang paling panjang ${DAILY_MAX_DAYS} hari.` };
  return { ok: true, value: { from, to, start: new Date(a - WIB_OFFSET_MS), end: new Date(b + DAY_MS - WIB_OFFSET_MS) } };
}

/** What a technician did to a ticket. `rma` is a claim handed over to the RMA desk: their part ends there. */
export type DailyEventKind = "start" | "pause" | "resume" | "done" | "rma" | "cancel" | "reject";

export type StatusLogRow = {
  ticketId: string;
  /** Who wrote it. */
  userId: string;
  oldStatus: string | null;
  newStatus: string;
  at: Date;
};
export type TimeLogRow = { ticketId: string; event: string; at: Date };

/** The two rows of one action are written side by side; they are seconds apart at most. */
const PAIR_MS = 5_000;

const MOVES: Record<string, DailyEventKind> = {
  "waiting>on_progress": "start",
  "on_progress>done": "done",
  "on_progress>rma_process": "rma",
  "on_progress>cancelled": "cancel",
  "waiting>cancelled": "cancel",
  "on_progress>rejected": "reject",
  "waiting>rejected": "reject",
};

/**
 * What one status log means as a day's work, or null when it is not work. The
 * ticket's time logs only decide between pause, resume and a photo upload,
 * which all read `on_progress → on_progress`.
 */
export function dailyEventOf(log: StatusLogRow, timeLogs: readonly TimeLogRow[]): DailyEventKind | null {
  const move = MOVES[`${log.oldStatus}>${log.newStatus}`];
  if (move) return move;
  if (log.oldStatus !== "on_progress" || log.newStatus !== "on_progress") return null;
  let best: TimeLogRow | null = null;
  for (const t of timeLogs) {
    if (t.ticketId !== log.ticketId || (t.event !== "PAUSE" && t.event !== "RESUME" && t.event !== "START")) continue;
    const gap = Math.abs(t.at.getTime() - log.at.getTime());
    if (gap <= PAIR_MS && (best === null || gap < Math.abs(best.at.getTime() - log.at.getTime()))) best = t;
  }
  return best === null ? null : best.event === "PAUSE" ? "pause" : "resume";
}

export type DailyTicketInfo = {
  id: string;
  code: string;
  type: string;
  /** The unit's name; null when none was filled in. */
  unit: string | null;
  store: string | null;
  /** The ticket's status now, not that day's. */
  status: string;
  jobs: { name: string; qty: number }[];
};

export type DailyTicket = Omit<DailyTicketInfo, "id"> & { events: { kind: DailyEventKind; at: string }[] };
export type DailyDay = { date: string; tickets: DailyTicket[] };
export type DailyRow = { user: { id: string; email: string; ssoSub: string | null }; days: DailyDay[] };

/**
 * One row per technician, ordered by id: a technician with no work has
 * `days: []`, so the reader can tell "nothing done" from "not known here".
 * Days run oldest first; a day's tickets by when they were first touched.
 */
export function dailyRows(input: {
  users: readonly { id: string; email: string; sso_sub: string | null }[];
  statusLogs: readonly StatusLogRow[];
  timeLogs: readonly TimeLogRow[];
  tickets: ReadonlyMap<string, DailyTicketInfo>;
}): DailyRow[] {
  const timeByTicket = new Map<string, TimeLogRow[]>();
  for (const t of input.timeLogs) timeByTicket.set(t.ticketId, [...(timeByTicket.get(t.ticketId) ?? []), t]);

  // user -> day -> ticket -> events
  const work = new Map<string, Map<string, Map<string, { kind: DailyEventKind; at: string }[]>>>();
  const logs = [...input.statusLogs].sort((a, b) => a.at.getTime() - b.at.getTime());
  for (const log of logs) {
    if (!input.tickets.has(log.ticketId)) continue;
    const kind = dailyEventOf(log, timeByTicket.get(log.ticketId) ?? []);
    if (kind === null) continue;
    const days = work.get(log.userId) ?? new Map<string, Map<string, { kind: DailyEventKind; at: string }[]>>();
    work.set(log.userId, days);
    const day = wibDayOf(log.at);
    const tickets = days.get(day) ?? new Map<string, { kind: DailyEventKind; at: string }[]>();
    days.set(day, tickets);
    tickets.set(log.ticketId, [...(tickets.get(log.ticketId) ?? []), { kind, at: log.at.toISOString() }]);
  }

  return [...input.users]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((u) => ({
      user: { id: u.id, email: u.email, ssoSub: u.sso_sub },
      days: [...(work.get(u.id) ?? [])]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([date, tickets]) => ({
          date,
          tickets: [...tickets].map(([ticketId, events]) => {
            const t = input.tickets.get(ticketId)!;
            return { code: t.code, type: t.type, unit: t.unit, store: t.store, status: t.status, jobs: t.jobs, events };
          }),
        })),
    }));
}

export type DailyResponse = {
  meta: {
    from: string;
    to: string;
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
    generatedAt: string;
  };
  data: DailyRow[];
};

/** One page of technicians, with its meta. A page past the end is empty, `hasMore: false`. */
export function dailyPage(rows: readonly DailyRow[], range: DailyRange, page: number, limit: number, now: number): DailyResponse {
  const total = rows.length;
  const start = (page - 1) * limit;
  return {
    meta: {
      from: range.from,
      to: range.to,
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      hasMore: start + limit < total,
      generatedAt: new Date(now).toISOString(),
    },
    data: rows.slice(start, start + limit),
  };
}

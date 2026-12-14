/**
 * GET /api/v1/technician-kpi — what HRIS reads (2026-12-14).
 *
 * HRIS scores technicians against HR's template; three of its indicators are
 * the Target Teknisi report's figures. So nothing is computed here: the route
 * feeds this module the report's own summary (lib/reports/technicians.ts) and
 * targets (lib/reports/targets.ts), and this only shapes them. The numbers are
 * the report's by construction.
 *
 * Owner's calls (2026-12-14):
 *   - `target` is the target after leave — what the report's bars measure
 *     against — with the target as set in `targetAsSet` and `leaveDays`.
 *   - Rows: every technician active now, plus anyone who did work in the
 *     month and has since left (the report's rule; no history of `is_active`
 *     is kept).
 *   - `notes` carries the report's two quality counts, counts only.
 *
 * Never in a row: names, customers, ticket codes, prices per line.
 *
 * Pure: the clock and every row come in as arguments.
 */
import { currentMonth, monthRange } from "@/lib/reports/parts";
import type { TechnicianTarget } from "@/lib/reports/technicians";
import { scaleTarget, targetFor, type LeaveShare, type TargetRow } from "@/lib/reports/targets";

export const KPI_DEFAULT_LIMIT = 100;
export const KPI_MAX_LIMIT = 200;

export type KpiMonth = { month: string; final: boolean };

/**
 * `month` is required, YYYY-MM, and not after the current WIB month. The
 * current month is answered with `final: false`: its figures still move.
 */
export function parseKpiMonth(raw: string | null, now: number): { ok: true; value: KpiMonth } | { ok: false; error: string } {
  if (!raw) return { ok: false, error: "Parameter month wajib, format YYYY-MM." };
  const month = raw.trim();
  if (!/^\d{4}-\d{2}$/.test(month) || !monthRange(month)) {
    return { ok: false, error: "Parameter month harus berformat YYYY-MM, misalnya 2026-11." };
  }
  const current = currentMonth(now);
  if (month > current) return { ok: false, error: `Bulan ${month} belum berjalan (bulan berjalan ${current}).` };
  return { ok: true, value: { month, final: month < current } };
}

/** `page` from 1, `limit` 1..200 (100 when absent; a larger one is cut to 200). */
export function parseKpiPaging(
  rawPage: string | null,
  rawLimit: string | null,
): { ok: true; page: number; limit: number } | { ok: false; error: string } {
  const int = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);
  const page = rawPage === null || rawPage === "" ? 1 : int(rawPage);
  if (!Number.isSafeInteger(page) || page < 1) return { ok: false, error: "Parameter page harus bilangan bulat mulai 1." };
  const limit = rawLimit === null || rawLimit === "" ? KPI_DEFAULT_LIMIT : int(rawLimit);
  if (!Number.isSafeInteger(limit) || limit < 1) {
    return { ok: false, error: `Parameter limit harus bilangan bulat 1 sampai ${KPI_MAX_LIMIT}.` };
  }
  return { ok: true, page, limit: Math.min(limit, KPI_MAX_LIMIT) };
}

export type KpiMeasures = { jobs: number | null; revenue: number | null; points: number | null };

export type KpiRow = {
  user: { id: string; email: string; ssoSub: string | null };
  actual: { jobs: number; revenue: number; points: number };
  /** The target after leave, as the report's bars use it; null when there is none. */
  target: KpiMeasures | null;
  /** The target as set (khusus, else the shop's default); null when there is none. */
  targetAsSet: KpiMeasures | null;
  /** Days of leave in the month that reduced the target. */
  leaveDays: number;
  notes: {
    /** Labour typed by hand instead of picked: done, but not counted in `jobs` / `points`. */
    untypedJobs: number;
    /** Job lines without a selling price: `revenue` is short by these. */
    unpricedLines: number;
  };
};

const measures = (t: KpiMeasures): KpiMeasures | null =>
  t.jobs === null && t.revenue === null && t.points === null ? null : { jobs: t.jobs, revenue: t.revenue, points: t.points };

/**
 * One row per technician in the report's summary, ordered by id. A summary row
 * whose account cannot be found is left out: there is nothing HRIS could match
 * it to.
 */
export function kpiRows(input: {
  month: string;
  summary: readonly TechnicianTarget[];
  users: ReadonlyMap<string, { email: string; sso_sub: string | null }>;
  targetRows: readonly TargetRow[];
  leave: ReadonlyMap<string, LeaveShare>;
}): KpiRow[] {
  const rows: KpiRow[] = [];
  for (const r of input.summary) {
    const user = input.users.get(r.technician.id);
    if (!user) continue;
    const asSet = targetFor(input.targetRows, r.technician.id, input.month);
    const scaled = scaleTarget(asSet, input.leave.get(r.technician.id));
    rows.push({
      user: { id: r.technician.id, email: user.email, ssoSub: user.sso_sub },
      actual: { jobs: r.jobs, revenue: r.revenue, points: r.points },
      target: measures(scaled),
      targetAsSet: measures(asSet),
      leaveDays: scaled.leaveDays,
      notes: { untypedJobs: r.untyped, unpricedLines: r.unpriced },
    });
  }
  return rows.sort((a, b) => (a.user.id < b.user.id ? -1 : a.user.id > b.user.id ? 1 : 0));
}

export type KpiResponse = {
  meta: {
    month: string;
    final: boolean;
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
    generatedAt: string;
  };
  data: KpiRow[];
};

/** One page of the rows, with its meta. A page past the end is empty, `hasMore: false`. */
export function kpiPage(rows: readonly KpiRow[], month: KpiMonth, page: number, limit: number, now: number): KpiResponse {
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const start = (page - 1) * limit;
  return {
    meta: {
      month: month.month,
      final: month.final,
      page,
      limit,
      total,
      totalPages,
      hasMore: start + limit < total,
      generatedAt: new Date(now).toISOString(),
    },
    data: rows.slice(start, start + limit),
  };
}

import "server-only";
import { db } from "@/lib/db";
import { summarizeTargets } from "@/lib/reports/technicians";
import { loadTargetData } from "@/lib/reports/technicians-data";
import { loadTargetRows } from "@/lib/reports/targets-data";
import { loadLeaveFactors } from "@/lib/day-off-server";
import { kpiRows, type KpiRow } from "./technician-kpi";

/**
 * Every technician's KPI row for a month, every store — the same loaders, in
 * the same way, as the Target Teknisi page (app/admin/reports/technicians)
 * with "Semua toko". Read only.
 */
export async function loadKpiRows(month: string): Promise<KpiRow[]> {
  const [data, targetRows] = await Promise.all([loadTargetData(month, null), loadTargetRows(month)]);
  const summary = summarizeTargets(data?.technicians ?? [], data?.doneTickets ?? [], data?.lines ?? []);
  const ids = summary.rows.map((r) => r.technician.id);
  const [leave, users] = await Promise.all([
    loadLeaveFactors(ids, month),
    ids.length === 0
      ? Promise.resolve([])
      : db.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true, sso_sub: true } }),
  ]);
  return kpiRows({
    month,
    summary: summary.rows,
    users: new Map(users.map((u) => [u.id, { email: u.email, sso_sub: u.sso_sub }])),
    targetRows,
    leave,
  });
}

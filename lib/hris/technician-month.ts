import "server-only";
import { db } from "@/lib/db";
import { loadLeaveFactors } from "@/lib/day-off-server";
import { loadTargetData } from "@/lib/reports/technicians-data";
import { loadTargetRows } from "@/lib/reports/targets-data";
import { summarizeTargets, type TargetLine } from "@/lib/reports/technicians";
import { scaleTarget, targetFor } from "@/lib/reports/targets";

export type KpiTicket = {
  id: string;
  code: string;
  unit: string | null;
  /** When it first reached `done`: the date that puts it in this month. */
  finishedAt: string | null;
  lines: TargetLine[];
  points: number;
  revenue: number;
  /** No job billed, a job without a price, or one typed by hand: worth a look before the month is locked. */
  issues: string[];
};

/** Exported for the test: what a technician should look at on a ticket. */
export function ticketIssues(lines: readonly TargetLine[]): string[] {
  if (lines.length === 0) return ["Belum ada jasa yang dicatat"];
  return [
    ...(lines.some((l) => l.jobId === null) ? ["Jasa belum terhubung ke Daftar Jasa"] : []),
    ...(lines.some((l) => l.jobId !== null && l.unitPrice === null) ? ["Ada jasa tanpa harga"] : []),
  ];
}

/**
 * One technician's month: the figures the KPI is made of and the tickets
 * behind them, from the report's own loaders, so what they check is what is
 * sent. A locked month comes back as it was locked.
 */
export async function loadTechnicianMonth(technicianId: string, month: string) {
  const [data, targetRows, leave] = await Promise.all([
    loadTargetData(month, null, technicianId),
    loadTargetRows(month),
    loadLeaveFactors([technicianId], month),
  ]);
  const summary = summarizeTargets(data?.technicians ?? [], data?.doneTickets ?? [], data?.lines ?? []);
  const mine = summary.rows.find((r) => r.technician.id === technicianId);
  const ids = (data?.doneTickets ?? []).map((t) => t.ticketId);
  const [tickets, finished] = ids.length
    ? await Promise.all([
        db.ticket.findMany({ where: { id: { in: ids } }, select: { id: true, ticket_code: true, device_name: true } }),
        db.ticketStatusLog.groupBy({ by: ["ticket_id"], where: { ticket_id: { in: ids }, new_status: "done" }, _min: { created_at: true } }),
      ])
    : [[], []];
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const doneAt = new Map(finished.map((f) => [f.ticket_id, f._min.created_at?.toISOString() ?? null]));

  const list: KpiTicket[] = ids.map((id) => {
    const lines = (data?.lines ?? []).filter((l) => l.ticketId === id);
    const counted = lines.filter((l) => l.jobId !== null);
    return {
      id,
      code: byId.get(id)?.ticket_code ?? "Tiket sudah dihapus",
      unit: byId.get(id)?.device_name ?? null,
      finishedAt: doneAt.get(id) ?? null,
      lines,
      points: counted.reduce((n, l) => n + (l.points ?? 0) * l.quantity, 0),
      revenue: counted.reduce((n, l) => n + (l.unitPrice ?? 0) * l.quantity, 0),
      issues: ticketIssues(lines),
    };
  });
  // What needs a look first, then the latest.
  list.sort((a, b) => b.issues.length - a.issues.length || (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""));

  return {
    jobs: mine?.jobs ?? 0,
    revenue: mine?.revenue ?? 0,
    points: mine?.points ?? 0,
    target: scaleTarget(targetFor(targetRows, technicianId, month), leave.get(technicianId)),
    tickets: list,
  };
}

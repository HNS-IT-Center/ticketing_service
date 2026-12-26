import "server-only";
import { cache } from "react";
import { db } from "@/lib/db";
import { canBeLocked } from "./kpi-calendar";
import type { LeaveShare, TargetRow } from "@/lib/reports/targets";
import type { TargetLine } from "@/lib/reports/technicians";

/**
 * Reading a locked month (KpiMonthFreeze). What is stored is what the target
 * report is made of — tickets, bill lines, targets, leave — not its totals, so
 * every screen and the KPI API keep their one set of sums, and a locked month
 * can still be shown per store or per technician.
 *
 * The three loaders in front of it (lib/reports/technicians-data.ts,
 * lib/reports/targets-data.ts, lib/day-off-server.ts) ask here first; nothing
 * else needs to know that a month is locked.
 */
export type FrozenMonth = {
  v: 1;
  technicians: { id: string; name: string; storeIds: string[] }[];
  doneTickets: { ticketId: string; technicianId: string; storeId: string | null }[];
  lines: TargetLine[];
  targetRows: TargetRow[];
  leave: Record<string, LeaveShare>;
};

export const loadFreeze = cache(async (month: string): Promise<{ frozenAt: Date; data: FrozenMonth } | null> => {
  if (!canBeLocked(month)) return null;
  const row = await db.kpiMonthFreeze.findUnique({ where: { month } });
  if (!row) return null;
  const data = row.data as unknown as FrozenMonth;
  // Never fall back to live figures for a month that is locked: they may differ.
  if (data?.v !== 1) throw new Error(`KPI month ${month} is locked in a form this version cannot read.`);
  return { frozenAt: row.frozen_at, data };
});

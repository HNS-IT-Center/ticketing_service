import "server-only";
import { db } from "@/lib/db";
import type { TargetRow } from "./targets";
import { loadFreeze } from "@/lib/hris/freeze-server";

/** Every target row in force by `month` — the table is small: a few rows a year. A locked month keeps the rows it was locked with. */
export async function loadTargetRows(month: string): Promise<TargetRow[]> {
  const frozen = await loadFreeze(month);
  if (frozen) return frozen.data.targetRows;
  return db.technicianTarget.findMany({
    where: { effective_month: { lte: month } },
    select: { scope: true, effective_month: true, jobs: true, revenue: true, points: true, use_default: true },
  });
}

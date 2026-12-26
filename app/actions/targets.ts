"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { monthRange } from "@/lib/reports/parts";
import { DEFAULT_SCOPE, readTargetForm } from "@/lib/reports/targets";
import { logActivity } from "@/lib/activity";
import { requirePage } from "@/lib/page-access";
import { loadFreeze } from "@/lib/hris/freeze-server";
import { monthName } from "@/lib/hris/kpi-calendar";

/**
 * Set a monthly target, from the month on screen onward.
 *
 * `scope` is "default" for every technician, or one technician's id. Saving
 * writes a row for (scope, month) — replacing one already set for that same
 * month — and leaves earlier months on the targets they had. A technician's
 * row may instead say "back to the default" (`use_default=1`).
 *
 * Administrator only: the target is the owner's call, like the report it sits on.
 */
export async function saveTargetAction(formData: FormData) {
  const session = await requirePage("edit_targets");

  const month = String(formData.get("month") ?? "");
  if (!monthRange(month)) return { error: "Bulan tidak valid." };
  if (await loadFreeze(month)) return { error: `KPI ${monthName(month)} sudah dikunci. Buka bulan berikutnya untuk mengubah target.` };

  const scope = String(formData.get("scope") ?? "");
  if (scope !== DEFAULT_SCOPE) {
    const tech = await db.user.findUnique({ where: { id: scope }, select: { role: true } });
    if (!tech || tech.role !== "Technician") return { error: "Teknisi tidak ditemukan." };
  }
  const useDefault = scope !== DEFAULT_SCOPE && formData.get("use_default") === "1";

  let values = { jobs: null as number | null, revenue: null as number | null, points: null as number | null };
  if (!useDefault) {
    const read = readTargetForm(formData);
    if (!read.ok) return { error: read.error };
    values = read.value;
  }

  await db.technicianTarget.upsert({
    where: { scope_effective_month: { scope, effective_month: month } },
    create: { scope, effective_month: month, ...values, use_default: useDefault, updated_by_id: session.userId },
    update: { ...values, use_default: useDefault, updated_by_id: session.userId },
  });

  const who =
    scope === DEFAULT_SCOPE
      ? "target bawaan"
      : `target ${(await db.user.findUnique({ where: { id: scope }, select: { name: true } }))?.name ?? "teknisi"}`;
  await logActivity(
    session,
    "target.update",
    useDefault
      ? `Mengembalikan ${who} ${month} ke target bawaan.`
      : `Mengubah ${who} mulai ${month}: ${values.jobs ?? "—"} jasa, omzet ${values.revenue ?? "—"}, ${values.points ?? "—"} poin.`,
    { type: "target", label: month },
  );

  revalidatePath("/admin/reports/technicians");
  revalidatePath("/technician/dashboard");
  return { success: true };
}

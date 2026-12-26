"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/session";
import { mayRunOwnerTools } from "@/lib/admin-roles";
import { logActivity } from "@/lib/activity";
import { currentMonth, monthRange } from "@/lib/reports/parts";
import { addMonths, canBeLocked, monthName } from "@/lib/hris/kpi-calendar";
import { loadFreeze } from "@/lib/hris/freeze-server";
import { loadHrisSyncState, saveHrisSourceMonth, syncHrisSchedule } from "@/lib/hris/schedule-sync";

/** Pengguna & Akses → Jadwal HRIS: the pull and which month starts using it. Owner and Administrator. */

const PATH = "/admin/settings/hris";
type Result = { success: string } | { error: string };

async function requireHrisAdmin() {
  const session = await requireRole("Administrator");
  if (!mayRunOwnerTools(session.role)) throw new Error("Unauthorized");
  return session;
}

export async function syncHrisScheduleAction(): Promise<Result> {
  await requireHrisAdmin();
  const res = await syncHrisSchedule(Date.now());
  revalidatePath(PATH);
  return res.ok ? { success: `Jadwal ditarik. ${res.matched} dari ${res.technicians} akun teknisi cocok.` } : { error: res.error };
}

/** `month` "" = back to the leave recorded in this app. A locked month cannot change source. */
export async function setHrisSourceAction(month: string): Promise<Result> {
  const session = await requireHrisAdmin();
  const now = Date.now();
  const state = await loadHrisSyncState();
  const before = state?.use_from_month ?? null;
  if (month !== "") {
    if (!monthRange(month) || !canBeLocked(month)) return { error: "Data HRIS baru bisa dipakai mulai Januari 2027." };
    if (month > addMonths(currentMonth(now), 1)) return { error: "Pilih paling jauh bulan depan." };
    if (await loadFreeze(month)) return { error: `KPI ${monthName(month)} sudah dikunci.` };
    if (!state?.last_success_at) return { error: "Tarik jadwal HRIS dulu sampai berhasil." };
  }
  await saveHrisSourceMonth(month || null);
  await logActivity(
    session,
    "hris.leave_source",
    month
      ? `Cuti untuk target memakai data HRIS mulai ${monthName(month)}${before ? ` (sebelumnya mulai ${monthName(before)})` : ""}.`
      : "Cuti untuk target kembali memakai catatan aplikasi ini.",
    { type: "access", label: "Jadwal HRIS" },
  );
  for (const p of [PATH, "/admin/reports/technicians", "/admin/dashboard", "/toko/teknisi", "/technician/dashboard", "/technician/kpi", "/technician/schedule"]) revalidatePath(p);
  return { success: month ? `Target mulai ${monthName(month)} memakai cuti dari HRIS.` : "Target kembali memakai cuti yang dicatat di aplikasi ini." };
}

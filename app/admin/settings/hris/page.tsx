import { redirect } from "next/navigation";
import { AlertTriangle, CheckCircle2, PlugZap } from "lucide-react";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/session";
import { mayRunOwnerTools } from "@/lib/admin-roles";
import { requestNow } from "@/lib/clock";
import { currentMonth, monthRange } from "@/lib/reports/parts";
import { loadOwnLeaveFactors } from "@/lib/day-off-server";
import { daysOfMonth, readWorkDays } from "@/lib/day-off";
import { addMonths, canBeLocked, monthName } from "@/lib/hris/kpi-calendar";
import { hrisLeaveShare, leaveDifferences, SCHEDULE_DAYS_AHEAD } from "@/lib/hris/schedule";
import { loadSchedule } from "@/lib/schedule-server";
import { wibDayKey } from "@/lib/store-dashboard";
import { scheduleDifferences, shiftDays, type ScheduleDifference } from "@/lib/store-schedule";
import { WEEKDAY_SHORT, weekdayOf } from "@/lib/day-off";
import { isHrisConfigured, loadHrisDays, loadHrisSyncState } from "@/lib/hris/schedule-sync";
import { loadFreeze } from "@/lib/hris/freeze-server";
import type { LeaveShare } from "@/lib/reports/targets";
import { UsersAccessHeader } from "@/components/users/UsersAccessTabs";
import { DataTable, type DataTableColumn } from "@/components/app/DataTable";
import { FilterChips } from "@/components/app/FilterChips";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SourceForm, SyncButton } from "./HrisControls";

export const metadata = { title: "Jadwal HRIS — HNS IT Center" };

type Row = {
  id: string;
  name: string;
  known: boolean;
  complete: boolean;
  own: LeaveShare | undefined;
  hris: LeaveShare;
  onlyHere: string[];
  onlyHris: string[];
};

const when = (d: Date) => d.toLocaleString("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "medium", timeStyle: "short" });
const dates = (days: string[]) => days.map((d) => Number(d.slice(8))).join(", ");
const shortDay = (d: string) => `${WEEKDAY_SHORT[weekdayOf(d)]} ${Number(d.slice(8))}/${Number(d.slice(5, 7))}`;
const share = (s: LeaveShare | undefined) => `${Math.round((s?.factor ?? 1) * 100)}%`;

/**
 * The HRIS schedule as this app holds it, beside the leave recorded here, and
 * the choice of which one targets use (owner, 2026-12-26). Differences are
 * settled in HRIS; nothing here is overwritten.
 */
export default async function HrisSchedulePage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const session = await requireRole("Administrator");
  if (!mayRunOwnerTools(session.role)) redirect("/unauthorized");

  const now = requestNow();
  const current = currentMonth(now);
  const months = [addMonths(current, -1), current];
  const requested = (await searchParams).month;
  const month = requested && months.includes(requested) ? requested : current;
  const range = monthRange(month)!;

  const [state, technicians] = await Promise.all([
    loadHrisSyncState(),
    db.user.findMany({ where: { role: "Technician", is_active: true }, select: { id: true, name: true, shift: true, work_days: true }, orderBy: { name: "asc" } }),
  ]);
  const ids = technicians.map((t) => t.id);
  const [year, mon] = month.split("-").map(Number);
  const [days, own, leaves] = await Promise.all([
    loadHrisDays(ids, month),
    loadOwnLeaveFactors(ids, month),
    db.technicianLeave.findMany({
      where: { technician_id: { in: ids }, date: { gte: new Date(Date.UTC(year, mon - 1, 1)), lt: new Date(Date.UTC(year, mon, 1)) } },
      select: { technician_id: true, date: true },
    }),
  ]);
  const monthDays = daysOfMonth(month).length;
  const rows: Row[] = technicians.map((t) => {
    const mine = days.get(t.id) ?? [];
    const here = leaves.filter((l) => l.technician_id === t.id).map((l) => l.date.toISOString().slice(0, 10));
    return {
      id: t.id,
      name: t.name,
      known: mine.length > 0,
      complete: mine.length === monthDays,
      own: own.get(t.id),
      hris: hrisLeaveShare(mine, month),
      ...leaveDifferences(here, mine),
    };
  });
  const unknown = rows.filter((r) => !r.known);
  const different = rows.filter((r) => r.onlyHere.length + r.onlyHris.length > 0);
  const incomplete = rows.filter((r) => r.known && !r.complete);

  // The next two weeks, day by day: this app's schedule beside HRIS.
  const firstDay = wibDayKey(now);
  const ahead = Array.from({ length: SCHEDULE_DAYS_AHEAD }, (_, i) => shiftDays(firstDay, i));
  const schedule = await loadSchedule(technicians, ahead);
  const scheduleDiffs = scheduleDifferences(
    technicians.flatMap((t) => ahead.map((day) => ({ technicianId: t.id, name: t.name, day, local: schedule.local(t.id, day), hris: schedule.hris(t.id, day) }))),
  );
  const noPattern = technicians.filter((t) => !readWorkDays(t.work_days));
  const covered = technicians.some((t) => ahead.some((d) => schedule.hris(t.id, d)));

  const from = state?.use_from_month ?? "";
  const candidates = [...new Set([addMonths(current, -1), current, addMonths(current, 1), ...(from ? [from] : [])])].filter(canBeLocked).sort();
  const open = await Promise.all(candidates.map(async (m) => (m === from || !(await loadFreeze(m)) ? m : null)));
  const options = open.filter((m): m is string => m !== null).map((m) => ({ month: m, label: monthName(m) }));
  const configured = isHrisConfigured();

  const columns: DataTableColumn<Row>[] = [
    { key: "name", header: "Teknisi", mobile: "title", cell: (r) => <span className="font-semibold">{r.name}</span> },
    { key: "own", header: "Cuti di sini", cell: (r) => `${r.own?.leave ?? 0} hari` },
    {
      key: "hris",
      header: "Cuti di HRIS",
      cell: (r) => (r.known ? `${r.hris.leave} hari${r.hris.partialMonth ? " · masuk/keluar bulan ini" : ""}` : <span className="text-tone-amber-fg">Belum ada data</span>),
    },
    { key: "share", header: "Target berlaku", cell: (r) => <span className="tabular-nums">{share(r.own)} → {r.known ? share(r.hris) : "100%"}</span> },
    {
      key: "diff",
      header: "Beda",
      cell: (r) =>
        r.onlyHere.length + r.onlyHris.length === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <span className="text-tone-amber-fg">
            {[r.onlyHere.length ? `hanya di sini: tgl ${dates(r.onlyHere)}` : null, r.onlyHris.length ? `hanya di HRIS: tgl ${dates(r.onlyHris)}` : null]
              .filter(Boolean)
              .join(" · ")}
          </span>
        ),
    },
  ];

  const diffColumns: DataTableColumn<ScheduleDifference>[] = [
    { key: "name", header: "Teknisi", mobile: "title", cell: (r) => <span className="font-semibold">{r.name}</span> },
    { key: "days", header: "Tanggal", cell: (r) => r.days.map(shortDay).join(", ") },
    { key: "local", header: "Jadwal lokal", cell: (r) => r.local },
    { key: "hris", header: "Jadwal HRIS", cell: (r) => <span className="font-medium">{r.hris}</span> },
  ];

  return (
    <div data-slot="admin-hris-schedule" className="flex flex-col gap-5">
      <UsersAccessHeader active="hris" description="Jadwal teknisi dari HRIS: jam kerja, libur, dan cuti untuk target. Ditarik otomatis tiap jam." />

      {!configured && (
        <Alert variant="warning">
          <PlugZap aria-hidden />
          <AlertTitle>Belum tersambung</AlertTitle>
          <AlertDescription>
            Pasang HRIS_API_TOKEN di Environment aplikasi Teknisi (Dokploy). Tokennya dibuat di HRIS dengan izin schedule.read. Selama kosong, target
            memakai cuti yang dicatat di aplikasi ini.
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-semibold">Penarikan</CardTitle>
            <CardDescription>{state?.last_success_at ? `Terakhir berhasil ${when(state.last_success_at)}` : "Belum pernah berhasil"}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col items-start gap-3">
            {state?.last_error && (
              <p role="alert" className="text-sm text-tone-red-fg">
                {state.last_error}
                {state.last_attempt_at && ` (${when(state.last_attempt_at)})`}
              </p>
            )}
            <SyncButton disabled={!configured} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-semibold">Sumber cuti</CardTitle>
            <CardDescription>
              {from ? `Memakai HRIS mulai ${monthName(from)}.` : "Sekarang memakai catatan aplikasi ini."} Satu bulan memakai satu sumber.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SourceForm key={from} current={from} options={options} />
          </CardContent>
        </Card>
      </div>

      <section aria-labelledby="beda-jadwal" className="flex flex-col gap-3">
        <h2 id="beda-jadwal" className="text-lg font-semibold">
          Beda jadwal dengan HRIS, {SCHEDULE_DAYS_AHEAD} hari ke depan
        </h2>
        {!covered ? (
          <p className="text-sm text-muted-foreground">Belum ada jadwal HRIS untuk hari-hari ini.</p>
        ) : scheduleDiffs.length === 0 ? (
          <Alert variant="success">
            <CheckCircle2 aria-hidden />
            <AlertDescription>Tidak ada beda pada teknisi yang jadwalnya ada di kedua aplikasi.</AlertDescription>
          </Alert>
        ) : (
          <DataTable
            columns={diffColumns}
            rows={scheduleDiffs}
            getRowKey={(r) => `${r.technicianId}-${r.days[0]}`}
            caption="Beda jadwal lokal dengan HRIS"
          />
        )}
        {noPattern.length > 0 && (
          <p className="text-sm text-muted-foreground">Tidak dibandingkan karena jadwal lokalnya belum diatur: {noPattern.map((t) => t.name).join(", ")}.</p>
        )}
        <p className="text-xs text-muted-foreground">
          Yang dipakai aplikasi ini adalah jadwal HRIS. Dibandingkan: masuk atau tidak, dan pagi atau siang; jam tidak dibandingkan karena jadwal lokal tidak
          menyimpan jam. Tabel ini tidak mengubah apa pun.
        </p>
      </section>

      <section aria-labelledby="beda" className="flex flex-col gap-3">
        <h2 id="beda" className="text-lg font-semibold">
          Beda cuti untuk target, {monthName(month)}
        </h2>
        <FilterChips
          label="Bulan"
          active={month}
          chips={months.map((m) => ({ key: m, label: monthName(m), href: `/admin/settings/hris?month=${m}` }))}
        />
        {state?.last_success_at && unknown.length + different.length + incomplete.length === 0 ? (
          <Alert variant="success">
            <CheckCircle2 aria-hidden />
            <AlertDescription>Semua teknisi cocok dan cutinya sama.</AlertDescription>
          </Alert>
        ) : (
          state?.last_success_at && (
            <Alert variant="warning">
              <AlertTriangle aria-hidden />
              <AlertDescription>
                <ul className="flex list-disc flex-col gap-1 pl-4">
                  {different.length > 0 && <li>{different.length} teknisi punya cuti yang berbeda. Betulkan di HRIS lewat HRD.</li>}
                  {unknown.length > 0 && (
                    <li>
                      Belum ada data HRIS: {unknown.map((r) => r.name).join(", ")}. Samakan email akunnya dengan email kerja di HRIS. Selama belum cocok,
                      targetnya tidak dikurangi.
                    </li>
                  )}
                  {incomplete.length > 0 && <li>Data bulan ini belum lengkap untuk {incomplete.length} teknisi. HRIS hanya memberi 31 hari ke belakang.</li>}
                </ul>
              </AlertDescription>
            </Alert>
          )
        )}
        <DataTable columns={columns} rows={rows} getRowKey={(r) => r.id} caption={`Cuti teknisi ${monthName(month)}: aplikasi ini dan HRIS`} />
        <p className="text-xs text-muted-foreground">
          &quot;Target berlaku&quot;: bagian target yang tersisa memakai catatan di sini → memakai HRIS. Libur mingguan, libur yang ditetapkan HRD dan hari
          libur nasional tidak mengurangi target. Setengah hari dihitung masuk. Bulan ini {Math.round((range.end.getTime() - range.start.getTime()) / 86_400_000)} hari.
        </p>
      </section>
    </div>
  );
}

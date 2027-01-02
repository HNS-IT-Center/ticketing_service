import { Lock, Pencil, Target } from "lucide-react";
import { requireRole } from "@/lib/session";
import { requestNow } from "@/lib/clock";
import { formatRupiah, formatRupiahCompact } from "@/lib/charges";
import { progress, targetCutNote } from "@/lib/reports/targets";
import { carryNote, deadlineText, kpiPhase, monthName, selectableMonths } from "@/lib/hris/kpi-calendar";
import { loadFreeze } from "@/lib/hris/freeze-server";
import { loadTechnicianMonth, type KpiTicket } from "@/lib/hris/technician-month";
import ProgressBar from "@/components/targets/ProgressBar";
import { DataTable, type DataTableColumn } from "@/components/app/DataTable";
import { EmptyState } from "@/components/app/EmptyState";
import { FilterChips } from "@/components/app/FilterChips";
import { PageHeader } from "@/components/app/PageHeader";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";

export const metadata = { title: "Angka KPI Saya — HNS IT Center" };

const day = (iso: string) => new Date(iso).toLocaleDateString("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "short" });

/**
 * The technician's own figures for this month and last, with the tickets they
 * come from, so a mistake is found before the month is locked (owner,
 * 2026-12-26). Always the person signed in; nobody else's.
 */
export default async function TechnicianKpiPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const session = await requireRole("Technician");
  const now = requestNow();
  const months = selectableMonths(now);
  const requested = (await searchParams).month;
  const month = months.find((m) => m.month === requested)?.month ?? months[0].month;

  const [mine, frozen] = await Promise.all([loadTechnicianMonth(session.userId, month), loadFreeze(month)]);
  const phase = kpiPhase(month, now);
  const cut = targetCutNote(mine.target);
  const measures = [
    { label: "Poin", value: String(mine.points), p: progress(mine.points, mine.target.points), format: undefined },
    { label: "Jasa", value: String(mine.jobs), p: progress(mine.jobs, mine.target.jobs), format: undefined },
    { label: "Omzet jasa", value: formatRupiah(mine.revenue), p: progress(mine.revenue, mine.target.revenue), format: formatRupiahCompact },
  ];

  const columns: DataTableColumn<KpiTicket>[] = [
    { key: "code", header: "Tiket", mobile: "title", cell: (t) => <span className="font-mono font-semibold whitespace-nowrap">{t.code}</span> },
    { key: "points", header: "Poin", mobile: "badge", cell: (t) => <strong className="whitespace-nowrap tabular-nums">{t.points} poin</strong> },
    { key: "unit", header: "Unit", cell: (t) => t.unit ?? "—" },
    { key: "date", header: "Selesai", cell: (t) => (t.finishedAt ? day(t.finishedAt) : "—") },
    {
      key: "lines",
      header: "Jasa",
      cell: (t) => (
        <div className="flex flex-col gap-0.5">
          {t.lines.map((l, i) => (
            <span key={i}>
              {l.jobName}
              {l.quantity > 1 && ` × ${l.quantity}`}
            </span>
          ))}
          {t.issues.map((issue) => (
            <span key={issue} className="text-xs font-medium text-tone-amber-fg">
              {issue}
            </span>
          ))}
        </div>
      ),
    },
  ];

  return (
    <div data-slot="technician-kpi" className="flex flex-col gap-5">
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <Target aria-hidden className="size-6" /> Angka KPI Saya
          </span>
        }
        description="Dari tiket yang kamu selesaikan dan jasa di Rincian Biaya. Angka ini yang dikirim ke HRIS."
      />
      <FilterChips
        label="Bulan"
        active={month}
        chips={months.map((m) => ({ key: m.month, label: monthName(m.month), href: `/technician/kpi?month=${m.month}` }))}
      />

      {frozen ? (
        <Alert>
          <Lock aria-hidden />
          <AlertTitle>Sudah dikunci</AlertTitle>
          <AlertDescription>Angka {monthName(month)} tidak berubah lagi, walaupun tiketnya diubah.</AlertDescription>
        </Alert>
      ) : phase === "open" ? (
        <Alert variant="warning">
          <Pencil aria-hidden />
          <AlertTitle>Cek sebelum {deadlineText(month)}</AlertTitle>
          <AlertDescription>
            Jasa atau harga yang salah: betulkan sendiri di tiketnya selama belum Completed. Kalau sudah Completed, minta Koordinator atau Head Teknisi.
          </AlertDescription>
        </Alert>
      ) : phase === "closed" ? (
        <Alert>
          <Lock aria-hidden />
          <AlertTitle>Waktu koreksi sudah lewat</AlertTitle>
          <AlertDescription>Koreksi {monthName(month)} ditutup {deadlineText(month)}.</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardContent className="flex flex-col gap-3">
          <div className="grid gap-4 sm:grid-cols-3">
            {measures.map((m) => (
              <div key={m.label} className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold text-muted-foreground">{m.label}</span>
                <span className="text-[1.375rem] leading-tight font-extrabold tabular-nums">{m.value}</span>
                <ProgressBar progress={m.p} format={m.format} />
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {mine.target.source === "none" ? "Belum ada target untuk bulan ini." : cut ? `Target sudah disesuaikan: ${cut}.` : "Target penuh, tidak ada cuti yang mengurangi."}
          </p>
        </CardContent>
      </Card>

      <section aria-labelledby="tiket" className="flex flex-col gap-3">
        <h2 id="tiket" className="text-lg font-semibold">
          Tiket yang dihitung ({mine.tickets.length})
        </h2>
        <DataTable
          columns={columns}
          rows={mine.tickets}
          getRowKey={(t) => t.id}
          rowHref={(t) => `/technician/tickets/${t.id}`}
          caption={`Tiket yang dihitung untuk KPI ${monthName(month)}`}
          empty={<EmptyState icon={Target} title="Belum ada tiket yang dihitung di bulan ini." />}
        />
        <p className="text-xs text-muted-foreground">
          Tiket masuk ke bulan saat pertama kali selesai. Klaim garansi, dan cleaning atau upgrade tanpa jasa tambahan, tidak dihitung di sini.
          {carryNote(month) && ` ${carryNote(month)}`}
        </p>
      </section>
    </div>
  );
}

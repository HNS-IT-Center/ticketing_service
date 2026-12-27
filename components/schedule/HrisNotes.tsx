import { AlertTriangle, Info } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Beside every form that sets a schedule here (owner, 2026-12-27): HRIS is
 * where it is set; what is saved here never reaches HRIS and only fills in days
 * HRIS has not given. Whether these forms close is the owner's decision.
 */
export function OfficialScheduleNote({ className }: { className?: string }) {
  return (
    <p data-slot="official-schedule-note" className={cn("flex items-start gap-2 rounded-lg border border-tone-blue-border bg-tone-blue-bg px-3 py-2 text-sm text-tone-blue-fg", className)}>
      <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>Jadwal resmi diatur di HRIS lewat HRD. Isian di sini hanya cadangan untuk hari yang belum ada di HRIS, dan tidak mengubah HRIS.</span>
    </p>
  );
}

/** Under a technician picker: the chosen one is not in today. It stops nothing. */
export function TechnicianAwayNote({ name, away }: { name: string | undefined; away: string | null | undefined }) {
  if (!name || !away) return null;
  return (
    <p role="status" data-slot="technician-away-note" className="flex items-start gap-1.5 text-sm text-tone-amber-fg">
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>
        {name} {away === "libur" ? "hari ini libur" : "hari ini tidak masuk"} menurut jadwal. Tiket tetap bisa ditugaskan.
      </span>
    </p>
  );
}

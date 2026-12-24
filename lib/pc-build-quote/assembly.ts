import type { Prisma } from "@prisma/client";
import { SYSTEM_JOBS } from "@/lib/service-jobs";

/**
 * A PC build's labour on its bill — the assembly fee is the technician's job
 * and counts toward their target like any service job (owner, 2026-11-16).
 *
 * Pure, like `lib/check-fee.ts`: the create action loads the Daftar Jasa and
 * writes what this returns.
 */

/** The name an assembly line carries when the Daftar Jasa has no assembly job. */
export const ASSEMBLY_JOB_NAME = "Jasa Rakit PC";
/** Accurate's service item "JASA RAKIT PC", which the e-commerce quotation bills the assembly as. */
export const ASSEMBLY_JOB_SKU = "101048";

export type LabourJob = {
  id: string;
  name: string;
  points: number;
  default_price: number | null;
  accurate_sku: string | null;
  system_key: string | null;
};

export type LabourLine = { name: string; sku: string | null; quantity: number; unitPrice: number | null };

const fold = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const isAssembly = (s: string) => fold(s).includes("rakit");

/** The assembly job by its fixed key, whatever it is called now. */
const assemblyJobOf = (jobs: LabourJob[]) => jobs.find((j) => j.system_key === SYSTEM_JOBS.pcAssembly) ?? null;

/** The job a quotation's service line is: its Accurate code, else its name, else the assembly job for an assembly line. */
export function labourJobFor(line: LabourLine, jobs: LabourJob[]): LabourJob | null {
  const sku = fold(line.sku);
  const assembly = assemblyJobOf(jobs);
  if (assembly && sku === ASSEMBLY_JOB_SKU) return assembly;
  return (
    (sku ? jobs.find((j) => fold(j.accurate_sku) === sku) : undefined) ??
    jobs.find((j) => fold(j.name) === fold(line.name)) ??
    (isAssembly(line.name) ? assembly : null)
  );
}

/**
 * The bill lines for a new PC build.
 *
 * - From a quotation: one line per service line, at the price it was sold for
 *   (a PDF prints no prices, so the job's default is used there).
 * - Without a quotation: one "Jasa Rakit PC" line at the job's default price.
 * - A quotation with no service line at all — a pre-built package may leave
 *   the step out — still records the job, with no price: the work was done,
 *   and what was charged for it is for whoever sets prices to fill in.
 *
 * `jobs` is the active Daftar Jasa, plus the assembly job even when inactive. Without a matching job the line keeps its
 * own name and price and earns no target points.
 */
export function pcBuildLabourCharges(
  ticketId: string,
  serviceLines: LabourLine[] | null,
  jobs: LabourJob[],
  createdById: string,
): Prisma.TicketChargeUncheckedCreateInput[] {
  const assemblyJob = assemblyJobOf(jobs);
  const line = (job: LabourJob | null, name: string, quantity: number, unitPrice: number | null) => ({
    ticket_id: ticketId,
    kind: "service_fee" as const,
    description: job?.name ?? name,
    quantity,
    unit_price: unitPrice,
    service_job_id: job?.id ?? null,
    job_points: job ? job.points : null,
    created_by_id: createdById,
  });

  if (serviceLines === null) return [line(assemblyJob, ASSEMBLY_JOB_NAME, 1, assemblyJob?.default_price ?? null)];
  if (serviceLines.length === 0) return [line(assemblyJob, ASSEMBLY_JOB_NAME, 1, null)];
  return serviceLines.map((l) => {
    const job = labourJobFor(l, jobs);
    return line(job, l.name, l.quantity, l.unitPrice ?? job?.default_price ?? null);
  });
}

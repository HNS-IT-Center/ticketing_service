import type { Prisma } from "@prisma/client";
import { wibYymm } from "@/lib/rma/direct-claim";

// ─── RMA code generator ────────────────────────────────────────────────────
// RMA-{STORECODE}-{YYMM}-{0001}, sequence restarting each month per store.
// Shared by the technician's handover and the desk's klaim langsung.

/**
 * The code's prefix. The month is the claim's, in WIB: now for a handover,
 * the original date for a claim moved from the desk's old records.
 */
export function rmaCodePrefix(storeCode: string | null, at: Date = new Date()): string {
  return `RMA-${storeCode ?? "HNS"}-${wibYymm(at)}-`;
}

/**
 * Allocates the next code INSIDE a transaction.
 *
 * Reading the highest existing code is a lost-update race: two handovers at one
 * store in the same instant both read the same maximum and then fight over the
 * same number. Under PostgreSQL that was serialised by
 * `pg_advisory_xact_lock`, which has no MariaDB equivalent that behaves the
 * same way — `GET_LOCK()` is scoped to the connection rather than the
 * transaction, so it would need its own release path and its own tests.
 *
 * Dropped rather than translated, because the correctness of the result never
 * rested on it: the unique index on `rma_code` rejects a duplicate, and the
 * caller retries on exactly that violation. Without the lock the retry fires
 * more often; the code it finally allocates is the same one.
 */
export async function allocateRmaCode(tx: Prisma.TransactionClient, prefix: string): Promise<string> {
  const last = await tx.rmaCase.findFirst({
    where: { rma_code: { startsWith: prefix } },
    orderBy: { rma_code: "desc" },
    select: { rma_code: true },
  });

  const lastSeq = last ? parseInt(last.rma_code.slice(prefix.length), 10) : 0;
  const next = Number.isNaN(lastSeq) ? 1 : lastSeq + 1;
  return `${prefix}${String(next).padStart(4, "0")}`;
}

/**
 * True when the error is a unique-constraint violation on rma_code specifically.
 *
 * Prisma reports the offending key differently depending on version and driver
 * — `meta.target` as a field array, `meta.constraint` as the index name, or only
 * in the message — so all three are inspected. A collision on ticket_id (a
 * second handover for the same ticket) must NOT match here: it is a real error
 * and retrying it would loop.
 */
export function isRmaCodeCollision(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { code?: string; message?: string; meta?: Record<string, unknown> };

  const isUniqueViolation =
    e.code === "P2002" || (e.message ?? "").includes("Unique constraint failed");
  if (!isUniqueViolation) return false;

  const haystack = `${JSON.stringify(e.meta ?? {})} ${e.message ?? ""}`;
  return haystack.includes("rma_code");
}

import type { TicketType } from "@prisma/client";
import { db } from "@/lib/db";
import { codeYear, formatTicketCode, usesNewCode } from "@/lib/ticket-number";

/**
 * The code for a store's next ticket. From 1 January 2027 WIB it has the new
 * shape (lib/ticket-number.ts) and takes a number from the store's counter;
 * until then the old one. The switch is by the clock, so the release can go
 * out before the day.
 */
export async function nextStoreTicketCode(storeCode: string, type: TicketType, at: Date = new Date()): Promise<string> {
  if (!usesNewCode(at)) return nextOldTicketCode(storeCode);
  return formatTicketCode(storeCode, type, at, await takeNumber(storeCode, codeYear(at)));
}

/**
 * The store's next number of the year. The counter row is locked from the
 * increment to the commit, so two tickets at the same moment never read the
 * same number. A number is spent once taken: a deleted ticket's is not given
 * out again, and a ticket that fails to save leaves a gap.
 */
async function takeNumber(storeCode: string, year: number): Promise<number> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`INSERT INTO \`TicketNumberCounter\` (\`store_code\`, \`year\`, \`last_number\`) VALUES (${storeCode}, ${year}, 1) ON DUPLICATE KEY UPDATE \`last_number\` = \`last_number\` + 1`;
    const row = await tx.ticketNumberCounter.findUniqueOrThrow({
      where: { store_code_year: { store_code: storeCode, year } },
      select: { last_number: true },
    });
    return row.last_number;
  });
}

/**
 * Next code in the shape used through 2026, derived from the HIGHEST code that store has.
 *
 * It used to read the most recently *created* ticket and add one, which assumes
 * creation order matches numbering order. It does not have to. A row with a
 * backdated `created_at`, a clock difference between app instances, or a ticket
 * moved between stores is enough to leave a low number on the newest row — and
 * then the next code duplicates one that already exists and the insert dies
 * with P2002 on `Ticket_ticket_code_key`. Seen in the wild: a store holding
 * NGW-000001..000009 whose newest row was NGW-000003, so every new ticket tried
 * to be NGW-000004 forever.
 *
 * The fallback branch was worse still: it used `count + 1`, which collides
 * after any deletion at all.
 *
 * Codes are zero-padded to a fixed width, so ordering by the string orders by
 * the number. The lookup is by code prefix rather than by `store_location_id`,
 * because the uniqueness constraint is on the code: a ticket that was moved to
 * another store still occupies its old number. Same approach as
 * `allocateRmaCode()` in app/actions/rma.ts.
 */
async function nextOldTicketCode(storeCode: string): Promise<string> {
  const prefix = `${storeCode}-`;
  const highest = await db.ticket.findFirst({
    where: { ticket_code: { startsWith: prefix } },
    orderBy: { ticket_code: "desc" },
    select: { ticket_code: true },
  });

  const lastSeq = highest ? parseInt(highest.ticket_code.slice(prefix.length), 10) : 0;
  const next = Number.isNaN(lastSeq) ? 1 : lastSeq + 1;
  return `${prefix}${String(next).padStart(6, "0")}`;
}

/** A unique-constraint failure specifically on `ticket_code`, not on some other column. */
export function isTicketCodeCollision(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { code?: string; message?: string; meta?: Record<string, unknown> };

  const isUniqueViolation =
    e.code === "P2002" || (e.message ?? "").includes("Unique constraint failed");
  if (!isUniqueViolation) return false;

  return `${JSON.stringify(e.meta ?? {})} ${e.message ?? ""}`.includes("ticket_code");
}

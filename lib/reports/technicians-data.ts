import "server-only";
import { db } from "@/lib/db";
import { monthRange } from "./parts";
import type { TargetLine, TechnicianRef } from "./technicians";
import { loadFreeze } from "@/lib/hris/freeze-server";
import { CARRY_MONTH } from "@/lib/hris/kpi-calendar";
import type { TicketType } from "@prisma/client";

const BILLED_TYPES: TicketType[] = ["service", "pc_build"];
/** Their bill holds add-ons only (owner, 2026-11-20): counted when one was billed, so a plain cleaning moves no figure. */
const ADD_ON_TYPES: TicketType[] = ["cleaning", "upgrade"];

type TargetData = { technicians: TechnicianRef[]; doneTickets: { ticketId: string; technicianId: string }[]; lines: TargetLine[] };

/**
 * A month of service work, ready for summarizeTargets: a locked month as it
 * was locked (lib/hris/freeze-server.ts), any other from the database as it is
 * now.
 */
export async function loadTargetData(
  month: string,
  storeId: string | null,
  /** Only this technician's work — the dashboard's own-progress card. */
  technicianId: string | null = null
): Promise<TargetData | null> {
  const frozen = await loadFreeze(month);
  if (!frozen) return loadTargetSource(month, storeId, technicianId);
  const { technicians, doneTickets, lines } = frozen.data;
  const tickets = doneTickets.filter((t) => (!storeId || t.storeId === storeId) && (!technicianId || t.technicianId === technicianId));
  const ids = new Set(tickets.map((t) => t.ticketId));
  const workers = new Set(tickets.map((t) => t.technicianId));
  return {
    // As live: the store's own technicians, plus whoever did work there.
    technicians: technicians
      .filter((t) => workers.has(t.id) || ((!storeId || t.storeIds.includes(storeId)) && (!technicianId || t.id === technicianId)))
      .map(({ id, name }) => ({ id, name })),
    doneTickets: tickets,
    lines: lines.filter((l) => ids.has(l.ticketId)),
  };
}

/**
 * The month from the database.
 *
 * Service tickets and PC builds — the tickets that carry a bill
 * (`billKindsFor`); a PC build's bill is its assembly fee, the technician's
 * job (owner, 2026-11-16). A cleaning or upgrade ticket counts only when an
 * add-on job ("Jasa service") was billed on it.
 *
 * A ticket counts in the month it FIRST reached `done`, ever — a ticket
 * sent back to work and finished again (BL7) is not counted twice, and does
 * not move to the later month. The credit goes to the technician holding the
 * ticket; a ticket with nobody on it is left out.
 *
 * One exception, the turn of the year: a ticket made before 1 January 2027
 * counts in December 2026 whenever it is finished (CARRY_MONTH).
 *
 * A ticket whose points an administrator took off still counts as work and
 * takings; its job points are 0.
 *
 * Technicians listed: every active one (of the store, when one is chosen), so
 * a month with no work shows as a zero rather than as an absence — plus anyone
 * who did work in the month and has since been deactivated or moved.
 */
export async function loadTargetSource(
  month: string,
  storeId: string | null = null,
  technicianId: string | null = null
): Promise<{
  technicians: (TechnicianRef & { storeIds: string[] })[];
  doneTickets: { ticketId: string; technicianId: string; storeId: string | null }[];
  lines: TargetLine[];
} | null> {
  const range = monthRange(month);
  if (!range) return null;
  const carryEnd = monthRange(CARRY_MONTH)!.end;
  const ticketFilter = {
    ...(month === CARRY_MONTH ? { created_at: { lt: carryEnd } } : month > CARRY_MONTH ? { created_at: { gte: carryEnd } } : {}),
    ...(storeId ? { store_location_id: storeId } : {}),
    ...(technicianId ? { technician_id: technicianId } : {}),
  };

  const firstDone = await db.ticketStatusLog.groupBy({
    by: ["ticket_id"],
    where: {
      new_status: "done",
      ...(month === CARRY_MONTH ? {} : { created_at: { lt: range.end } }),
      ticket: {
        OR: [
          { ticket_type: { in: BILLED_TYPES } },
          { ticket_type: { in: ADD_ON_TYPES }, charges: { some: { kind: "service_fee" } } },
        ],
        ...ticketFilter,
      },
    },
    _min: { created_at: true },
  });
  const ticketIds = firstDone
    .filter((g) => g._min.created_at !== null && g._min.created_at >= range.start)
    .map((g) => g.ticket_id);

  const [tickets, staff] = await Promise.all([
    ticketIds.length === 0
      ? Promise.resolve([])
      : db.ticket.findMany({
          where: { id: { in: ticketIds }, technician_id: { not: null } },
          select: {
            id: true,
            points_excluded_at: true,
            store_location_id: true,
            technician: { select: { id: true, name: true, store_assignments: { select: { store_id: true } } } },
            charges: {
              where: { kind: "service_fee" },
              select: { service_job_id: true, description: true, quantity: true, unit_price: true, job_points: true },
            },
          },
        }),
    db.user.findMany({
      where: {
        role: "Technician",
        is_active: true,
        ...(storeId ? { store_assignments: { some: { store_id: storeId } } } : {}),
        ...(technicianId ? { id: technicianId } : {}),
      },
      select: { id: true, name: true, store_assignments: { select: { store_id: true } } },
      orderBy: { name: "asc" },
    }),
  ]);

  const ref = (u: { id: string; name: string; store_assignments: { store_id: string }[] }) => ({
    id: u.id,
    name: u.name,
    storeIds: u.store_assignments.map((s) => s.store_id),
  });
  const technicians = new Map(staff.map((s) => [s.id, ref(s)]));
  const doneTickets: { ticketId: string; technicianId: string; storeId: string | null }[] = [];
  const lines: TargetLine[] = [];
  for (const t of tickets) {
    if (!t.technician) continue;
    technicians.set(t.technician.id, ref(t.technician));
    doneTickets.push({ ticketId: t.id, technicianId: t.technician.id, storeId: t.store_location_id });
    for (const c of t.charges) {
      lines.push({
        ticketId: t.id,
        technicianId: t.technician.id,
        jobId: c.service_job_id,
        jobName: c.description,
        quantity: c.quantity,
        unitPrice: c.unit_price,
        // An administrator took this ticket's points off (Hapus poin): the work
        // and takings still count, the points do not — as on the leaderboard.
        points: t.points_excluded_at ? 0 : c.job_points,
      });
    }
  }

  return { technicians: [...technicians.values()], doneTickets, lines };
}

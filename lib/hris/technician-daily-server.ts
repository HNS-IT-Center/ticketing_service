import "server-only";
import { db } from "@/lib/db";
import { dailyRows, type DailyRange, type DailyRow, type DailyTicketInfo } from "./technician-daily";

/**
 * Every technician's worked tickets per day in the range. Read only.
 *
 * Technicians listed: every active one, plus anyone with a log in the range
 * who has since been deactivated — the Target Teknisi report's rule.
 */
export async function loadDailyRows(range: DailyRange): Promise<DailyRow[]> {
  const logs = await db.ticketStatusLog.findMany({
    where: { created_at: { gte: range.start, lt: range.end }, changer: { role: "Technician" } },
    select: { ticket_id: true, changed_by: true, old_status: true, new_status: true, created_at: true },
  });
  const ticketIds = [...new Set(logs.map((l) => l.ticket_id))];
  const [users, timeLogs, tickets] = await Promise.all([
    db.user.findMany({
      where: { role: "Technician", OR: [{ is_active: true }, { id: { in: [...new Set(logs.map((l) => l.changed_by))] } }] },
      select: { id: true, email: true, sso_sub: true },
    }),
    ticketIds.length === 0
      ? Promise.resolve([])
      : db.ticketTimeLog.findMany({
          // A minute either side: the pair of an action at midnight may fall just outside the range.
          where: {
            ticket_id: { in: ticketIds },
            created_at: { gte: new Date(range.start.getTime() - 60_000), lt: new Date(range.end.getTime() + 60_000) },
          },
          select: { ticket_id: true, event: true, created_at: true },
        }),
    ticketIds.length === 0
      ? Promise.resolve([])
      : db.ticket.findMany({
          where: { id: { in: ticketIds } },
          select: {
            id: true,
            ticket_code: true,
            ticket_type: true,
            status: true,
            device_name: true,
            device_type_other: true,
            store_location: { select: { name: true } },
            charges: { where: { kind: "service_fee" }, orderBy: { created_at: "asc" }, select: { description: true, quantity: true } },
          },
        }),
  ]);

  return dailyRows({
    users,
    statusLogs: logs.map((l) => ({ ticketId: l.ticket_id, userId: l.changed_by, oldStatus: l.old_status, newStatus: l.new_status, at: l.created_at })),
    timeLogs: timeLogs.map((t) => ({ ticketId: t.ticket_id, event: t.event, at: t.created_at })),
    tickets: new Map<string, DailyTicketInfo>(
      tickets.map((t) => [
        t.id,
        {
          id: t.id,
          code: t.ticket_code,
          type: t.ticket_type,
          unit: t.device_name?.trim() || t.device_type_other?.trim() || null,
          store: t.store_location?.name ?? null,
          status: t.status,
          jobs: t.charges.map((c) => ({ name: c.description.trim(), qty: c.quantity })),
        },
      ]),
    ),
  });
}

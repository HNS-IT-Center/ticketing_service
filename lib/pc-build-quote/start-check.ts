import "server-only";

import { db } from "@/lib/db";
import { SYSTEM_JOBS } from "@/lib/service-jobs";
import { ASSEMBLY_JOB_NAME } from "./assembly";
import { ASSEMBLY_PRICE_BEFORE_START, FIRST_BUILD_BEFORE_START, isBuildTicket } from "./build-ticket";

/**
 * Why a build ticket may not leave `waiting` yet, or null when it may
 * (owner, 2026-12-17). One copy for the technician's and the admin's status
 * actions:
 *
 *   1. Rakit PC and Upgrade Rakitan PC: the First Build photo is in.
 *   2. Upgrade Rakitan PC: the "Jasa Rakit PC" line its intake put on the bill
 *      has a price. The quotation's assembly price is for a whole build, so on
 *      an upgrade the technician sets it. A line that was removed asks nothing.
 */
export async function buildStartBlocker(ticket: {
  id: string;
  ticket_type: string;
  device_type: string;
  first_build_url: string | null | undefined;
}): Promise<string | null> {
  if (!isBuildTicket(ticket.ticket_type, ticket.device_type)) return null;
  if (!ticket.first_build_url) return FIRST_BUILD_BEFORE_START;
  if (ticket.ticket_type !== "upgrade") return null;
  const unpriced = await db.ticketCharge.count({
    where: {
      ticket_id: ticket.id,
      kind: "service_fee",
      unit_price: null,
      OR: [{ service_job: { system_key: SYSTEM_JOBS.pcAssembly } }, { description: ASSEMBLY_JOB_NAME }],
    },
  });
  return unpriced > 0 ? ASSEMBLY_PRICE_BEFORE_START : null;
}

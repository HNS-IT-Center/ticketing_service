import "server-only";
import type { TicketStatus, TicketType } from "@prisma/client";
import { db } from "@/lib/db";
import { ticketPartyName } from "@/lib/ticket-party";
import { daysSince, enteredStatusAt } from "@/lib/store-followups";
import { servicePartLabel } from "@/lib/service-parts";
import { PC_DEVICE_TYPES } from "@/lib/pc-build-quote/build-ticket";
import { buildStageOf, finishedBuildPhotos, type BuildStage, type FinishedPhoto, type OutgoingKind } from "@/lib/stock";

export type BuildRow = {
  ticketId: string;
  code: string;
  status: TicketStatus;
  stage: BuildStage;
  /** An Upgrade on a Rakitan PC, worked like a build (isBuildTicket). */
  upgrade: boolean;
  store: string | null;
  customer: string;
  technician: string | null;
  sales: string | null;
  quoteCode: string | null;
  components: number;
  /** Who ticked the quotation against what was brought in, at intake. */
  intakeCheck: { by: string | null; at: Date } | null;
  photos: { url: string; title: string }[];
  /**
   * The finished build, every component in place — what the cashier uploads
   * to Accurate. See `finishedBuildPhotos` for where they come from.
   */
  finishedPhotos: FinishedPhoto[];
  /** Days in the current status. */
  days: number;
  createdAt: Date;
  /** Last change to the ticket — the list's order. */
  updatedAt: Date;
};

/**
 * Every PC build — and every Upgrade on a Rakitan PC, worked the same way —
 * that is not cancelled or rejected, latest activity first, with where
 * it stands — read only. Photos are the components photographed at intake
 * and the finished build (the technician's photo, and Sales' revision).
 */
export async function loadBuilds(storeIds: string[] | undefined, now: number): Promise<BuildRow[]> {
  const tickets = await db.ticket.findMany({
    where: {
      // The same set as isBuildTicket: pc_build, or an Upgrade on a PC.
      OR: [{ ticket_type: "pc_build" }, { ticket_type: "upgrade", device_type: { in: [...PC_DEVICE_TYPES] } }],
      status: { notIn: ["cancelled", "rejected"] },
      ...(storeIds ? { store_location_id: { in: storeIds } } : {}),
    },
    // Latest activity first, as All Tickets: a build finished or handed over
    // today rises to the top even when it was opened weeks ago.
    orderBy: [{ updated_at: "desc" }, { created_at: "desc" }],
    select: {
      id: true,
      ticket_code: true,
      ticket_type: true,
      status: true,
      created_at: true,
      updated_at: true,
      store_location: { select: { name: true } },
      technician: { select: { name: true } },
      sales: { select: { name: true } },
      is_for_self: true,
      customer_name: true,
      user: { select: { name: true } },
      pc_build_detail: { select: { quote_code: true, verified_at: true, verified_by_name: true, first_build_url: true, revision_build_url: true } },
      _count: { select: { pc_components: true, upgrade_details: true } },
      attachments: { orderBy: { created_at: "asc" }, select: { file_url: true, file_type: true, kind: true } },
      status_logs: { select: { new_status: true, created_at: true } },
    },
  });

  return tickets.flatMap((t) => {
    const stage = buildStageOf(t.status);
    if (!stage) return [];
    const d = t.pc_build_detail;
    const finishedPhotos = finishedBuildPhotos(t.ticket_code, d, t.attachments);
    const photos = [
      ...t.attachments.filter((a) => a.kind === "build_photo").map((a, i) => ({ url: a.file_url, title: `Foto komponen saat masuk ${i + 1}` })),
      ...finishedPhotos.map(({ url, title }) => ({ url, title })),
    ];
    return [
      {
        ticketId: t.id,
        code: t.ticket_code,
        status: t.status,
        stage,
        upgrade: t.ticket_type === "upgrade",
        store: t.store_location?.name ?? null,
        customer: ticketPartyName(t) ?? "—",
        technician: t.technician?.name ?? null,
        sales: t.sales?.name ?? null,
        quoteCode: d?.quote_code ?? null,
        // An Upgrade without a quotation has no component list: its items are the upgrades picked.
        components: t._count.pc_components || (t.ticket_type === "upgrade" ? t._count.upgrade_details : 0),
        intakeCheck: d?.verified_at ? { by: d.verified_by_name, at: d.verified_at } : null,
        photos,
        finishedPhotos,
        days: daysSince(enteredStatusAt(t.status, t.status_logs, t.created_at), now),
        createdAt: t.created_at,
        updatedAt: t.updated_at,
      },
    ];
  });
}

export type OutgoingRow = {
  key: string;
  kind: OutgoingKind;
  ticketId: string;
  code: string;
  ticketType: TicketType;
  status: TicketStatus;
  store: string | null;
  technician: string | null;
  at: Date;
  /** "Baterai", "RAM", the quotation's group — what kind of thing it is. */
  category: string;
  name: string;
  sku: string | null;
  quantity: number;
  photos: { url: string; title: string }[];
};

export type OutgoingFilter = {
  start: Date;
  end: Date;
  /** Limited to these stores; undefined = every store. */
  storeIds?: string[];
  kind?: OutgoingKind;
  q?: string;
  /** Only parts still without an Accurate code. */
  uncoded?: boolean;
};

/**
 * Every part that went out on a ticket in the period, newest first, from the
 * three places they are recorded:
 *
 *   service  replaced parts (TicketReplacedPart), dated when recorded, with
 *            their own photos;
 *   upgrade  items fitted on an upgrade ticket, dated with the ticket;
 *   pc_build components of a build, dated with the ticket, with the build's
 *            photos (intake and finished).
 *
 * Cancelled and rejected tickets are left out — nothing went out on them.
 */
export async function loadOutgoingParts(f: OutgoingFilter): Promise<OutgoingRow[]> {
  const ticketWhere = {
    status: { notIn: ["cancelled", "rejected"] as TicketStatus[] },
    ...(f.storeIds ? { store_location_id: { in: f.storeIds } } : {}),
  };
  const inPeriod = { gte: f.start, lt: f.end };
  const q = f.q?.trim();
  const uncoded = f.uncoded ? { OR: [{ sku: null }, { sku: "" }] } : {};
  const TICKET = {
    id: true,
    ticket_code: true,
    ticket_type: true,
    status: true,
    created_at: true,
    store_location: { select: { name: true } },
    technician: { select: { name: true } },
  } as const;

  const want = (k: OutgoingKind) => !f.kind || f.kind === k;
  const [service, upgrade, build] = await Promise.all([
    want("service")
      ? db.ticketReplacedPart.findMany({
          where: {
            created_at: inPeriod,
            ticket: ticketWhere,
            ...uncoded,
            ...(q ? { OR: [{ item_name: { contains: q } }, { sku: { contains: q } }, { ticket: { ticket_code: { contains: q } } }] } : {}),
          },
          orderBy: { created_at: "desc" },
          select: {
            id: true,
            part: true,
            item_name: true,
            sku: true,
            quantity: true,
            created_at: true,
            photos: { orderBy: { created_at: "asc" }, select: { file_url: true } },
            ticket: { select: TICKET },
          },
        })
      : [],
    want("upgrade")
      ? db.ticketUpgradeDetail.findMany({
          where: {
            ticket: { ...ticketWhere, created_at: inPeriod, ...(q ? { OR: [{ ticket_code: { contains: q } }] } : {}) },
            ...uncoded,
          },
          select: { id: true, item_name: true, sku: true, quantity: true, upgrade: { select: { name: true } }, ticket: { select: TICKET } },
        })
      : [],
    // An Upgrade on a Rakitan PC records the goods ticked against its
    // quotation here too (2026-12-17); they are listed as the upgrade's.
    want("pc_build") || want("upgrade")
      ? db.ticketPcBuildComponent.findMany({
          where: {
            ticket: { ...ticketWhere, created_at: inPeriod },
            ...uncoded,
            ...(q
              ? { OR: [{ component_name: { contains: q } }, { sku: { contains: q } }, { ticket: { ticket_code: { contains: q } } }] }
              : {}),
          },
          orderBy: { id: "asc" },
          select: {
            id: true,
            component_name: true,
            quote_label: true,
            catalog_category: true,
            sku: true,
            quantity: true,
            ticket: { select: TICKET },
          },
        })
      : [],
  ]);

  // An upgrade's search has to look at the item too, and the item name is
  // optional with the upgrade type as its fallback — simplest done here.
  const upgradeRows = q
    ? upgrade.filter((u) => [u.item_name, u.sku, u.upgrade.name, u.ticket.ticket_code].some((v) => v?.toLowerCase().includes(q.toLowerCase())))
    : upgrade;

  // A build's photos: the components at intake and the finished build.
  const buildTicketIds = [...new Set(build.map((b) => b.ticket.id))];
  const [attachments, details] = buildTicketIds.length
    ? await Promise.all([
        db.ticketAttachment.findMany({
          where: { ticket_id: { in: buildTicketIds } },
          orderBy: { created_at: "asc" },
          select: { ticket_id: true, file_url: true, file_type: true, kind: true },
        }),
        db.ticketPcBuildDetail.findMany({
          where: { ticket_id: { in: buildTicketIds } },
          select: { ticket_id: true, first_build_url: true, revision_build_url: true },
        }),
      ])
    : [[], []];
  const buildPhotos = new Map<string, { url: string; title: string }[]>();
  const codes = new Map(build.map((b) => [b.ticket.id, b.ticket.ticket_code]));
  const detailOf = new Map(details.map((d) => [d.ticket_id, d]));
  for (const id of buildTicketIds) {
    const own = attachments.filter((a) => a.ticket_id === id);
    buildPhotos.set(id, [
      ...own.filter((a) => a.kind === "build_photo").map((a, i) => ({ url: a.file_url, title: `Foto komponen saat masuk ${i + 1}` })),
      ...finishedBuildPhotos(codes.get(id) ?? "", detailOf.get(id) ?? null, own).map(({ url, title }) => ({ url, title })),
    ]);
  }

  const base = (t: (typeof service)[number]["ticket"]) => ({
    ticketId: t.id,
    code: t.ticket_code,
    ticketType: t.ticket_type,
    status: t.status,
    store: t.store_location?.name ?? null,
    technician: t.technician?.name ?? null,
  });

  const rows: OutgoingRow[] = [
    ...service.map((p) => ({
      ...base(p.ticket),
      key: `s_${p.id}`,
      kind: "service" as const,
      at: p.created_at,
      category: servicePartLabel(p.part),
      name: p.item_name?.trim() || servicePartLabel(p.part),
      sku: p.sku || null,
      quantity: p.quantity,
      photos: p.photos.map((ph, i) => ({ url: ph.file_url, title: `Foto part ${i + 1}` })),
    })),
    ...upgradeRows.map((u) => ({
      ...base(u.ticket),
      key: `u_${u.id}`,
      kind: "upgrade" as const,
      at: u.ticket.created_at,
      category: u.upgrade.name,
      name: u.item_name?.trim() || u.upgrade.name,
      sku: u.sku || null,
      quantity: u.quantity,
      photos: [],
    })),
    ...build.filter((c) => want(c.ticket.ticket_type === "upgrade" ? "upgrade" : "pc_build")).map((c) => ({
      ...base(c.ticket),
      key: `b_${c.id}`,
      kind: c.ticket.ticket_type === "upgrade" ? ("upgrade" as const) : ("pc_build" as const),
      at: c.ticket.created_at,
      category: c.quote_label || c.catalog_category || "Komponen",
      name: c.component_name,
      sku: c.sku || null,
      quantity: c.quantity,
      photos: buildPhotos.get(c.ticket.id) ?? [],
    })),
  ];
  return rows.sort((a, b) => +b.at - +a.at || a.code.localeCompare(b.code));
}

/** The numbers on the Admin Stok dashboard. */
export async function loadStockSummary(now: number, monthStart: Date, uncodedSince: Date, storeIds?: string[]) {
  const notClosed = {
    status: { notIn: ["cancelled", "rejected"] as TicketStatus[] },
    ...(storeIds ? { store_location_id: { in: storeIds } } : {}),
  };
  const [builds, partsThisMonth, uncodedParts] = await Promise.all([
    loadBuilds(storeIds, now),
    db.ticketReplacedPart.count({ where: { created_at: { gte: monthStart }, ticket: notClosed } }),
    db.ticketReplacedPart.count({ where: { created_at: { gte: uncodedSince }, OR: [{ sku: null }, { sku: "" }], ticket: notClosed } }),
  ]);
  return { builds, partsThisMonth, uncodedParts };
}

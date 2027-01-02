"use server";

import { z } from "zod";
import { redirect, unstable_rethrow } from "next/navigation";
import { revalidatePath } from "next/cache";
import { customAlphabet } from "nanoid";
import { randomBytes } from "crypto";
import { db } from "@/lib/db";
import type { TicketType, Prisma } from "@prisma/client";
import { nextStoreTicketCode, isTicketCodeCollision } from "@/lib/ticket-code";
import { requireSession } from "@/lib/session";
import { uploadToR2, getExt, getFileType } from "@/lib/r2";
import { sendTicketStatusEmail } from "@/lib/email";
import { publicTicketPath, ticketsListHrefForRoleName } from "@/lib/routes";
import { newPublicShortCode } from "@/lib/short-code";
import { logActivity } from "@/lib/activity";
import { TICKET_TYPE_LABELS } from "@/lib/ticket-export";
import { MAX_BUILD_PHOTOS, MAX_UNIT_PHOTOS } from "@/lib/attachment-kind";
import { readStoredQuote } from "@/lib/pc-build-quote/read";
import { findQuoteSales, matchQuoteToCatalog, ticketUsingQuote } from "@/lib/pc-build-quote/resolve";
import type { ParsedQuote, QuoteItem } from "@/lib/pc-build-quote/parse";
import { readApiQuote } from "@/lib/pc-build-quote/api-quote";
import { pcBuildLabourCharges } from "@/lib/pc-build-quote/assembly";
import { buildIndexes, parseQuoteRef, readExcluded, type EcommerceQuote } from "@/lib/ecommerce/quote-contract";
import { notifyNewTicket } from "@/lib/new-ticket-notify";
import { checkFeeCharge } from "@/lib/check-fee";
import { SYSTEM_JOBS } from "@/lib/service-jobs";
import { CatalogUnavailableError, getCatalogItem } from "@/lib/catalog/hns-data";
import { NO_STOCK } from "@/lib/catalog/items";
import type { CatalogItem } from "@/lib/catalog/items";
import { catalogBrand } from "@/lib/catalog/brand";
import { parsePostedItems, parseUpgradeSelections, typedItems } from "@/lib/catalog/picked-items";
import { resolvePostedItems, type ResolvedItem } from "@/lib/catalog/resolve-picked";
import { getTicketPoints } from "@/lib/points";
import { PC_BUILD_NEEDS_QUOTE } from "@/lib/pc-build-quote/required";
import {
  buildPhotosTooFew,
  MAX_DEVICE_TYPE_OTHER,
  UPGRADE_PC_NEEDS_QUOTE,
  UPGRADE_NOT_FOR_ROLE,
  mayCreateUpgrade,
  minBuildPhotos,
  isBuildTicket,
  needsQuotation,
} from "@/lib/pc-build-quote/build-ticket";
import { isAdminRole } from "@/lib/admin-roles";
import { storageFailedMessage } from "@/lib/upload-limit";
import { TICKET_NOT_CREATED, ticketPartlySavedMessage } from "@/lib/ticket-create-error";

const nanoid = customAlphabet("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", 8);

const IMAGE_URL = /\.(jpe?g|png|gif|webp|heic|heif)(\?.*)?$/i;



/** A quotation as read again at intake, from the e-commerce API or the stored PDF. */
type IntakeQuote = {
  head: Omit<ParsedQuote, "lines">;
  items: QuoteItem[];
  /** The stored PDF; null for an API quotation. */
  url: string | null;
  /** The API body, kept as the record of what was checked; null for a PDF. */
  api: EcommerceQuote | null;
  /** Indexes of `items` the technician took out of the build: sold, not assembled. */
  excluded: number[];
};

/** A quotation's service lines: the bill's, not things in the box. */
function quoteServiceLines(quote: IntakeQuote) {
  return quote.items
    .filter((i) => i.kind === "service")
    .map((i) => ({ name: i.name, sku: i.sku, quantity: i.quantity, unitPrice: i.unitPrice }));
}

/**
 * The build header (TicketPcBuildDetail) and the goods ticked against the
 * quotation, for a Rakit PC ticket and an Upgrade on a Rakitan PC.
 *
 * `first_build_url` starts empty: First Build is the photo of the components
 * laid out before assembly, uploaded on the ticket before work starts — never
 * an intake file (owner, 2026-12-17).
 */
async function writeQuoteBuild(
  ticketId: string,
  quote: IntakeQuote | null,
  extraComponents: ResolvedItem[],
  session: { userId: string; name: string },
  typedSalesName: string | null,
): Promise<void> {
  await db.ticketPcBuildDetail.create({
    data: {
      ticket_id: ticketId,
      ...(quote
        ? {
            quote_code: quote.head.code,
            quote_url: quote.url,
            quote_customer: quote.head.customer,
            quote_sales_name: quote.head.salesName,
            quote_total: quote.head.total,
            quote_source: quote.api ? ("api" as const) : ("pdf" as const),
            ...(quote.api
              ? {
                  quote_revision: quote.api.revision,
                  quote_public_url: quote.api.publicUrl,
                  quote_priced_at: Number.isNaN(Date.parse(quote.api.pricedAt)) ? null : new Date(quote.api.pricedAt),
                  quote_snapshot: quote.api as unknown as Prisma.InputJsonValue,
                }
              : {}),
            verified_at: new Date(),
            verified_by_id: session.userId,
            verified_by_name: session.name,
          }
        : typedSalesName
          ? { quote_sales_name: typedSalesName }
          : {}),
    },
  });
  // The quotation's lines first, in its order, then anything added by hand.
  // Its service lines are not things in the box: they are the bill's; and
  // the lines taken out of the build are not the technician's.
  const kept = quote ? buildIndexes(quote.items, quote.excluded) : [];
  const componentRows = [
    ...(quote?.items ?? []).filter((_, n) => kept.includes(n)).map((i) => ({
      ticket_id: ticketId,
      component_name: i.name,
      catalog_item_id: i.catalogItemId,
      sku: i.sku,
      catalog_category: i.catalogCategory,
      quantity: i.quantity,
      quote_label: i.label,
    })),
    ...extraComponents.map((c) => ({
      ticket_id: ticketId,
      component_name: c.name,
      catalog_item_id: c.catalog_item_id,
      sku: c.sku,
      catalog_category: c.catalog_category,
      quantity: c.quantity,
    })),
  ];
  if (componentRows.length > 0) await db.ticketPcBuildComponent.createMany({ data: componentRows });
}

/** The labour lines for the bill (lib/pc-build-quote/assembly), from the active Daftar Jasa and the assembly job. */
async function writeLabour(
  ticketId: string,
  serviceLines: ReturnType<typeof quoteServiceLines> | null,
  createdById: string,
): Promise<void> {
  const jobs = await db.serviceJob.findMany({
    where: { OR: [{ is_active: true }, { system_key: SYSTEM_JOBS.pcAssembly }] },
    select: { id: true, name: true, points: true, default_price: true, accurate_sku: true, system_key: true },
  });
  const labour = pcBuildLabourCharges(ticketId, serviceLines, jobs, createdById);
  if (labour.length > 0) await db.ticketCharge.createMany({ data: labour });
}

// ─── Create Ticket ─────────────────────────────────────────────────────────
export async function createTicketAction(formData: FormData) {
  // Set once the ticket row exists: a failure after that must not ask for a retry.
  let savedCode: string | null = null;
  try {
    const session = await requireSession();

  const ticket_type = formData.get("ticket_type") as string;
  const device_type = formData.get("device_type") as string;
  const notes = formData.get("notes") as string | null;
  const customer_type = (formData.get("customer_type") as string) || "User";
  // A store-stock unit has no customer: whatever arrived in the customer fields
  // is discarded rather than stored, so no invented name ever reaches a list.
  const unit_ownership_raw = (formData.get("unit_ownership") as string | null) || "customer";
  const isStoreStock = unit_ownership_raw === "store_stock";
  const stock_origin = ((formData.get("stock_origin") as string | null) || "").trim();
  const customer_name = isStoreStock ? null : (formData.get("customer_name") as string | null);
  const customer_email = isStoreStock ? null : (formData.get("customer_email") as string | null) || null;
  const customer_address = isStoreStock ? null : (formData.get("customer_address") as string | null);
  const customer_phone = isStoreStock ? null : (formData.get("phone") as string | null);
  const technician_id = (formData.get("technician_id") as string | null) || null;
  // `let`: a PC build opened from a quotation takes the sales printed on it
  // when none was picked (below).
  let sales_id = (formData.get("sales_id") as string | null) || null;

  // New CS intake fields
  const store_location_id = (formData.get("store_location_id") as string | null) || null;
  const service_category = (formData.get("service_category") as string | null) || null;
  const accessories = (formData.get("accessories") as string | null) || null;
  const device_condition = (formData.get("device_condition") as string | null) || null;
  const device_name = (formData.get("device_name") as string | null) || null;
  const device_sn = (formData.get("device_sn") as string | null) || null;
  const warranty_status = (formData.get("warranty_status") as string | null) || null;
  
  const is_overnight = formData.get("is_overnight") === "1";
  const is_overnight_check = formData.get("is_overnight_check") === "1";
  const checking_fee = is_overnight_check ? 50000 : null;
  const pickup_method = (formData.get("pickup_method") as string | null) || null;
  const terms_accepted = formData.get("terms_accepted") === "1";
  const technician_notes = (formData.get("technician_notes") as string | null) || null;

  // A Rakit PC ticket, and an Upgrade on a Rakitan PC, are worked from the
  // e-commerce quotation with intake, first-build and finished photos
  // (lib/pc-build-quote/build-ticket, owner 2026-12-17).
  if (ticket_type === "upgrade" && !mayCreateUpgrade(session.role)) return { error: UPGRADE_NOT_FOR_ROLE };
  const buildTicket = isBuildTicket(ticket_type, device_type);
  // An Upgrade is on a Rakitan PC, a laptop, or a device typed under
  // "Lainnya" (a PC AIO) — no Office/Gaming split any more.
  const deviceTypeOther =
    ticket_type === "upgrade" && device_type === "Other_Device"
      ? ((formData.get("device_type_other") as string | null) ?? "").trim().replace(/\s+/g, " ")
      : "";
  if (ticket_type === "upgrade" && device_type === "Other_Device") {
    if (!deviceTypeOther) return { error: "Tulis jenis perangkatnya, mis. PC AIO." };
    if (deviceTypeOther.length > MAX_DEVICE_TYPE_OTHER) {
      return { error: `Jenis perangkat maksimal ${MAX_DEVICE_TYPE_OTHER} karakter.` };
    }
  }

  // ── Warranty claim intake requirements ──
  // Enforced here rather than in the form alone: the RMA desk verifies the unit
  // against its serial number and purchase date, so a claim cannot be opened
  // without both. Other ticket types are unaffected.
  //
  // Store stock is the exception for the date: the shop bought the unit from a
  // supplier, and there is no customer purchase to date. Stock is only ever
  // claimed, so it is refused on any other ticket type.
  if (unit_ownership_raw !== "customer" && unit_ownership_raw !== "store_stock") {
    return { error: "Kepemilikan unit tidak valid." };
  }
  if (isStoreStock && ticket_type !== "warranty_claim") {
    return { error: "Unit stok toko hanya bisa dibuat sebagai tiket klaim garansi." };
  }
  if (isStoreStock && !stock_origin) {
    return { error: "Asal stok wajib diisi untuk unit stok toko." };
  }
  if (ticket_type === "warranty_claim") {
    // Enforced so that a claim with no customer name always means store stock;
    // lib/ticket-party.ts relies on it to label those rows.
    if (!isStoreStock && (!customer_name?.trim() || !customer_phone?.trim())) {
      return { error: "Nama dan nomor HP customer wajib diisi untuk klaim unit milik customer." };
    }
    // Picked from the catalogue or typed — the desk and the vendor need a name.
    const pickedFromCatalog = ((formData.get("device_catalog_item_id") as string | null) || "").trim();
    if (!pickedFromCatalog && !device_name?.trim()) {
      return { error: "Nama perangkat wajib diisi untuk tiket klaim garansi." };
    }
    if (!device_sn?.trim()) {
      return { error: "Serial number (SN) wajib diisi untuk tiket klaim garansi." };
    }
    const purchaseDateRaw = ((formData.get("purchase_date") as string | null) || "").trim();
    if (!isStoreStock && !purchaseDateRaw) {
      return { error: "Tanggal pembelian wajib diisi untuk tiket klaim garansi." };
    }
    if (purchaseDateRaw && Number.isNaN(new Date(purchaseDateRaw).getTime())) {
      return { error: "Tanggal pembelian tidak valid." };
    }
  }

  // Photos of the claimed unit as it arrived, taken at the counter. Kept apart
  // from the invoice (AttachmentKind) so the RMA desk sees which is which and
  // the handover's invoice picker never offers a photo of the laptop.
  const unitPhotoUrls = (formData.getAll("unit_photo_urls") as string[]).filter(Boolean);
  if (unitPhotoUrls.length > 0) {
    if (ticket_type !== "warranty_claim") {
      return { error: "Foto barang klaim hanya untuk tiket klaim garansi." };
    }
    if (unitPhotoUrls.length > MAX_UNIT_PHOTOS) {
      return { error: `Maksimal ${MAX_UNIT_PHOTOS} foto barang klaim.` };
    }
    if (unitPhotoUrls.some((u) => !IMAGE_URL.test(u))) {
      return { error: "Foto barang klaim harus berupa gambar." };
    }
  }

  // The unit picked from the catalogue at intake: re-read there by id, so the
  // name and SKU on record are the catalogue's and not whatever the browser
  // sent — the rule addReplacedPartAction follows for parts. Read only: this
  // app never writes to Accurate.
  const deviceCatalogRaw = ((formData.get("device_catalog_item_id") as string | null) || "").trim();
  let deviceCatalog: CatalogItem | null = null;
  if (deviceCatalogRaw) {
    const catalogId = Number(deviceCatalogRaw);
    if (!Number.isInteger(catalogId) || catalogId <= 0) {
      return { error: "Unit dari katalog tidak valid." };
    }
    try {
      deviceCatalog = await getCatalogItem(catalogId, NO_STOCK);
    } catch (err) {
      if (!(err instanceof CatalogUnavailableError)) throw err;
      console.error("[CATALOG LOOKUP]", err.message);
      return {
        error: "Katalog barang sedang tidak dapat dihubungi. Hapus pilihan katalog dan ketik nama unit secara manual.",
      };
    }
    if (!deviceCatalog) return { error: "Unit tidak ditemukan di katalog." };
  }

  // A PC build's components and the item fitted for each upgrade, picked from
  // the catalogue or typed. Picked items are re-read by id like the unit above.
  // All of it is settled before any upload, so a list the catalogue cannot
  // confirm stores nothing at all.
  let pcComponents: ResolvedItem[] = [];
  let upgradeRows: { upgrade_id: string; item: ResolvedItem | null }[] = [];
  if (ticket_type === "pc_build") {
    // A form loaded before this release still posts the old plain names.
    const posted = formData.has("pc_components_json")
      ? parsePostedItems(formData.get("pc_components_json") as string | null)
      : { ok: true as const, value: typedItems(formData.getAll("pcComponents") as string[]) };
    if (!posted.ok) return { error: posted.error };
    const resolved = await resolvePostedItems(posted.value);
    if (!resolved.ok) return { error: resolved.error };
    pcComponents = resolved.items;
  }
  if (ticket_type === "upgrade") {
    const selections = formData.has("upgrade_selections_json")
      ? parseUpgradeSelections(formData.get("upgrade_selections_json") as string | null)
      : {
          ok: true as const,
          value: (formData.getAll("upgrade_ids") as string[]).filter(Boolean).map((upgradeId) => ({ upgradeId, item: null })),
        };
    if (!selections.ok) return { error: selections.error };
    const resolved = await resolvePostedItems(selections.value.flatMap((s) => (s.item ? [s.item] : [])));
    if (!resolved.ok) return { error: resolved.error };
    let next = 0;
    upgradeRows = selections.value.map((s) => ({
      upgrade_id: s.upgradeId,
      item: s.item ? (resolved.items.at(next++) ?? null) : null,
    }));
  }

  // A PC build opened from its e-commerce quotation (lib/pc-build-quote), read
  // from the e-commerce API (`quote_ref`) or from the uploaded PDF
  // (`quote_url`). Either way it is read again here rather than trusting the
  // list the browser showed; every component and peripheral must have been
  // ticked as matching what was brought in, and the components photographed.
  // A mismatch is not recorded: the form sends the person back to have the
  // quotation revised. Its service lines are not ticked: they go on the bill.
  let quote: IntakeQuote | null = null;
  let quoteSales: { id: string; name: string } | null = null;
  let buildPhotoUrls: string[] = [];
  const quoteUrl = ((formData.get("quote_url") as string | null) || "").trim();
  const quoteRef = ((formData.get("quote_ref") as string | null) || "").trim();
  if (quoteUrl || quoteRef) {
    if (!buildTicket) return { error: "Quotation rakitan hanya untuk tiket Rakit PC dan Upgrade Rakitan PC." };
    if (quoteRef) {
      const ref = parseQuoteRef(quoteRef);
      if (!ref || ref.by !== "code") return { error: "Kode quotation tidak valid. Muat ulang quotation-nya." };
      const read = await readApiQuote(ref);
      if (!read.ok) return { error: read.error };
      // Only a change to its lines bumps the revision; a note or a DP mark
      // does not, and must not send the person back (e-commerce, 2026-11-16).
      const ticked = Number(formData.get("quote_revision"));
      if (ticked !== read.raw.revision) {
        return {
          error:
            `Quotation ${read.raw.code} direvisi sejak dimuat (revisi ${ticked} → ${read.raw.revision}). ` +
            "Muat ulang quotation-nya dan cek lagi komponennya.",
        };
      }
      const q = read.quote;
      quote = {
        head: { code: q.code, customer: q.customer, salesName: q.salesName, date: q.date, total: q.total },
        items: q.items,
        url: null,
        api: read.raw,
        excluded: [],
      };
      quoteSales = q.sales;
    } else {
      const read = await readStoredQuote(quoteUrl);
      if (!read.ok) return { error: read.error };
      const { lines, ...head } = read.quote;
      const used = await ticketUsingQuote(head.code);
      if (used) return { error: `Quotation ${head.code} sudah dibuat tiketnya: ${used.ticket_code}.` };
      const [matched, sales] = await Promise.all([matchQuoteToCatalog(lines), findQuoteSales(head.salesName)]);
      quote = { head, items: matched.items, url: quoteUrl, api: null, excluded: [] };
      quoteSales = sales;
    }
    const excluded = readExcluded(formData.get("quote_excluded") as string | null, quote.items);
    if (!excluded.ok) return { error: excluded.error };
    quote.excluded = excluded.value;
    if (Number(formData.get("quote_checked_count")) !== buildIndexes(quote.items, quote.excluded).length) {
      return {
        error:
          "Semua komponen di quotation harus dicentang sesuai sebelum tiket dibuat. Bila ada yang tidak sesuai, " +
          "minta sales merevisi quotation lalu muat ulang quotation-nya.",
      };
    }
    // The quotation names its sales; a sales picked by hand on the form wins.
    if (!sales_id && quoteSales) sales_id = quoteSales.id;
  }
  // Every PC build is opened from its quotation (owner, 2026-11-18): a build
  // started without one carries no checked list and no component photos, and
  // the cashier's Dokumentasi Rakitan page cannot find it. Builds opened
  // before this rule are linked afterwards with "Tautkan quotation".
  if (ticket_type === "pc_build" && !quote) {
    return { error: PC_BUILD_NEEDS_QUOTE };
  }
  // The same for an Upgrade on a Rakitan PC bringing two items or more; a
  // single item is picked from the catalogue instead (owner, 2026-12-17).
  if (ticket_type === "upgrade" && needsQuotation(ticket_type, device_type, upgradeRows.length) && !quote) {
    return { error: UPGRADE_PC_NEEDS_QUOTE };
  }
  // Every build ticket, quotation or not, comes in photographed: the build and
  // each component or item brought in — or, for a one-item Upgrade, the item.
  if (buildTicket) {
    buildPhotoUrls = (formData.getAll("build_photo_urls") as string[]).filter(Boolean);
    const minPhotos = minBuildPhotos(ticket_type, device_type, upgradeRows.length);
    if (buildPhotoUrls.length < minPhotos) return { error: buildPhotosTooFew(minPhotos) };
    if (buildPhotoUrls.length > MAX_BUILD_PHOTOS) return { error: `Maksimal ${MAX_BUILD_PHOTOS} foto komponen rakitan.` };
    if (buildPhotoUrls.some((u) => !IMAGE_URL.test(u))) return { error: "Foto komponen rakitan harus berupa gambar." };
  }
  // The sales of a PC build, typed by name while sales still work in the
  // e-commerce system and have no account here (owner, 2026-11-14). Kept on the
  // build as written; linked to a Sales account only when one matches the name.
  const typedSalesName =
    ticket_type === "pc_build" ? ((formData.get("sales_name") as string | null) ?? "").trim().replace(/\s+/g, " ").slice(0, 100) || null : null;
  if (typedSalesName && !sales_id) {
    const account = await findQuoteSales(typedSalesName);
    if (account) sales_id = account.id;
  }

  // Generate ticket code
  const store = store_location_id
    ? await db.storeLocation.findUnique({
        where: { id: store_location_id },
        select: { id: true, code: true },
      })
    : null;

  const allocateCode = () =>
    store ? nextStoreTicketCode(store.code, ticket_type as TicketType) : Promise.resolve(`TKT-${nanoid()}`);

  const ticket_code = await allocateCode();

  const public_share_token = randomBytes(24).toString("hex");
  const public_short_code = newPublicShortCode();

  // ── Handle attachments FIRST ──
  // Support two modes:
  //   1. Pre-uploaded temp URLs (multi-step form) — passed as "preuploaded_urls[]" strings
  //   2. Raw File uploads (legacy single-step forms) — passed as "ticket_files" and "progress_files"
  const preuploadedUrls = (formData.getAll("preuploaded_urls") as string[]).filter(Boolean);

  let uploadedFiles: { publicUrl: string, fileType: "image" | "video" | "pdf" }[] = [];

  if (preuploadedUrls.length > 0) {
    // Mode 1: files already in R2 — just derive the type from extension
    uploadedFiles = preuploadedUrls.map((url) => {
      const ext = url.split(".").pop()?.toLowerCase() ?? "";
      const fileType: "image" | "video" | "pdf" =
        ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif"].includes(ext) ? "image" :
        ["mp4", "webm", "mov", "avi"].includes(ext) ? "video" :
        "pdf";
      return { publicUrl: url, fileType };
    });
  } else {
    // Mode 2: raw files (legacy)
    const ticketFiles = (formData.getAll("ticket_files") as File[]).filter(f => f.size > 0);
    const progressFiles = (formData.getAll("progress_files") as File[]).filter(f => f.size > 0);
    const files = [...ticketFiles, ...progressFiles];

    if (files.length > 0) {
      const uploadOps = files.map(async (file) => {
        if (file.size === 0) return null;

        const ext = getExt(file.type, file.name);
        const filename = `${ticket_code}_${nanoid()}.${ext}`;
        const path = `tickets/${session.userId}/${filename}`;

        const publicUrl = await uploadToR2(file, path);
        const fileType = getFileType(file.type);

        return { publicUrl, fileType };
      });

      try {
        uploadedFiles = (await Promise.all(uploadOps)).filter((f): f is { publicUrl: string, fileType: "image" | "video" | "pdf" } => f !== null);
      } catch (err) {
        console.error("[UPLOAD ERROR]", err);
        return { error: storageFailedMessage("lampiran") };
      }
    }
  }

  // ── Now it's safe to create the DB record ──
  //
  // Two people at the same counter can allocate the same number in the gap
  // between reading the highest code and inserting, so a duplicate is retried
  // with a freshly read code rather than thrown at whoever pressed Save second.
  // Only a collision on `ticket_code` is retried; any other unique violation is
  // a real error and is rethrown.
  const ticketData: Prisma.TicketUncheckedCreateInput = {
      ticket_code,
      user_id: session.userId,
      ticket_type: ticket_type as any,
      device_type: device_type as any,
      device_type_other: deviceTypeOther || null,
      is_for_self: false,
      customer_type: customer_type as any,
      customer_name,
      customer_phone,
      customer_email,
      customer_address,
      technician_id: technician_id || null,
      sales_id: sales_id || null,
      notes: notes || null,
      status: "waiting",
      store_location_id,
      service_category: service_category as any,
      accessories,
      device_condition,
      device_name: deviceCatalog?.name ?? device_name,
      device_catalog_item_id: deviceCatalog?.id ?? null,
      device_sku: deviceCatalog?.sku ?? null,
      device_catalog_category: deviceCatalog?.category ?? null,
      device_brand: deviceCatalog ? catalogBrand(deviceCatalog) : null,
      device_sn,
      warranty_status,
      is_overnight,
      is_overnight_check,
      checking_fee,
      pickup_method: pickup_method as any,
      terms_accepted,
      technician_notes,
      public_share_token,
      public_short_code,
  };

  let ticket: { id: string; public_share_token: string | null } | null = null;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < 3 && ticket === null; attempt++) {
    try {
      ticket = await db.ticket.create({
        data: ticketData,
        select: { id: true, public_share_token: true },
      });
    } catch (err) {
      if (!isTicketCodeCollision(err)) throw err;
      lastError = err;
      ticketData.ticket_code = await allocateCode();
    }
  }

  if (ticket === null) {
    console.error("[TICKET CODE COLLISION] exhausted retries", lastError);
    return { error: "Gagal membuat nomor tiket. Silakan coba lagi." };
  }
  savedCode = ticketData.ticket_code;

  const followUps: Promise<unknown>[] = [];

  // Write attachment records. On a claim, the intake upload box is the
  // purchase invoice, and is marked as such.
  const attachmentRows = [
    ...uploadedFiles.map((f) => ({
      ticket_id: ticket.id,
      file_url: f.publicUrl,
      file_type: f.fileType,
      kind: ticket_type === "warranty_claim" ? ("invoice" as const) : null,
    })),
    ...unitPhotoUrls.map((url) => ({
      ticket_id: ticket.id,
      file_url: url,
      file_type: "image" as const,
      kind: "unit_photo" as const,
    })),
    ...(quote?.url ? [{ ticket_id: ticket.id, file_url: quote.url, file_type: "pdf" as const, kind: "quotation" as const }] : []),
    ...buildPhotoUrls.map((url) => ({
      ticket_id: ticket.id,
      file_url: url,
      file_type: "image" as const,
      kind: "build_photo" as const,
    })),
  ];
  if (attachmentRows.length > 0) {
    followUps.push(db.ticketAttachment.createMany({ data: attachmentRows }));
  }

  followUps.push(
    db.ticketStatusLog.create({
      data: {
        ticket_id: ticket.id,
        old_status: null,
        new_status: "waiting",
        changed_by: session.userId,
      },
    })
  );

  switch (ticket_type) {
    case "service": {
      followUps.push(db.ticketServiceDetail.create({ data: { ticket_id: ticket.id } }));
      const job = checking_fee
        ? await db.serviceJob.findUnique({
            where: { system_key: SYSTEM_JOBS.checkFee },
            select: { id: true, name: true, points: true },
          })
        : null;
      const feeLine = checkFeeCharge(ticket.id, checking_fee, job, session.userId);
      if (feeLine) followUps.push(db.ticketCharge.create({ data: feeLine }));
      break;
    }
    case "warranty_claim": {
      const purchaseDate = ((formData.get("purchase_date") as string | null) || "").trim();
      followUps.push(
        db.ticketWarrantyDetail.create({
          data: {
            ticket_id: ticket.id,
            purchase_date: purchaseDate ? new Date(purchaseDate) : null,
            unit_ownership: isStoreStock ? "store_stock" : "customer",
            stock_origin: isStoreStock ? stock_origin : null,
          },
        })
      );
      break;
    }
    case "cleaning": {
      const pkg = formData.get("service_package") as string;
      followUps.push(
        db.ticketCleaningDetail.create({
          data: { ticket_id: ticket.id, service_package: pkg as any },
        })
      );
      break;
    }
    case "upgrade": {
      // An Upgrade on a Rakitan PC records its quotation and the goods ticked
      // against it like a build. Its labour is not taken from the quotation —
      // the e-commerce prices a whole build's assembly — but every one gets a
      // "Jasa Rakit PC" line without a price, which the technician fills in
      // before work can start (lib/pc-build-quote/start-check, owner 2026-12-17).
      if (quote) followUps.push(writeQuoteBuild(ticket.id, quote, [], session, null));
      if (buildTicket) followUps.push(writeLabour(ticket.id, [], session.userId));
      if (upgradeRows.length > 0) {
        followUps.push(
          db.ticketUpgradeDetail.createMany({
            data: upgradeRows.map(({ upgrade_id, item }) => ({
              ticket_id: ticket.id,
              upgrade_id,
              item_name: item?.name ?? null,
              catalog_item_id: item?.catalog_item_id ?? null,
              sku: item?.sku ?? null,
              catalog_category: item?.catalog_category ?? null,
              quantity: item?.quantity ?? 1,
            })),
          })
        );
      }
      break;
    }
    case "pc_build": {
      followUps.push(
        writeQuoteBuild(ticket.id, quote, pcComponents, session, typedSalesName),
        // The assembly is the technician's job on the bill (lib/pc-build-quote/assembly).
        writeLabour(ticket.id, quote ? quoteServiceLines(quote) : null, session.userId),
      );
      break;
    }
  }

  await Promise.all(followUps);

  const typeLabel = TICKET_TYPE_LABELS[ticket_type as keyof typeof TICKET_TYPE_LABELS] ?? ticket_type;
  await logActivity(
    session,
    "ticket.create",
    `Membuat tiket ${ticketData.ticket_code} (${typeLabel})${customer_name ? ` untuk ${customer_name}` : ""}${device_name ? `, unit ${device_name}` : ""}` +
      `${quote ? ` dari quotation ${quote.head.code}${quote.api ? ` rev. ${quote.api.revision}` : ""} (${buildIndexes(quote.items, quote.excluded).length} barang dicek sesuai, ${buildPhotoUrls.length} foto${quote.excluded.length ? `; bukan rakitan: ${quote.excluded.map((n) => quote!.items[n].name).join(", ")}` : ""})` : ""}.`,
    { type: "ticket", id: ticket.id, label: ticketData.ticket_code },
  );

  await notifyNewTicket({
    ticketId: ticket.id,
    ticketCode: ticketData.ticket_code,
    typeLabel,
    storeId: store_location_id,
    technicianId: technician_id,
    creatorId: session.userId,
  });

  if (customer_email) {
    const { headers } = await import("next/headers");
    const headersList = await headers();
    const host = headersList.get("host");
    const protocol = headersList.get("x-forwarded-proto") || "https";
    const appUrl = host ? `${protocol}://${host}` : (process.env.NEXT_PUBLIC_APP_URL || "");

    sendTicketStatusEmail({
      to: customer_email,
      customerName: customer_name || "Customer",
      ticketCode: ticket_code,
      status: "waiting",
      ticketPath: publicTicketPath(new Date(), public_share_token, public_short_code),
      appUrl,
    }).catch((err) => console.error("[EMAIL CREATE ERROR]", err));
  }

  // One mapping, from lib/routes.ts. The if-chain this replaces named three
  // roles and sent everyone else — in practice RMA — to
  // `/ticket/${public_share_token}`, a route that has never existed, so a
  // successful creation ended on a 404.
  const redirectUrl = ticketsListHrefForRoleName(session.role);

    return { success: true, redirectUrl };
  } catch (err) {
    unstable_rethrow(err);
    console.error("[createTicketAction Error]:", savedCode ?? "(not created)", err);
    return { error: savedCode ? ticketPartlySavedMessage(savedCode) : TICKET_NOT_CREATED };
  }
}

// ─── Send Message ──────────────────────────────────────────────────────────
export async function sendMessageAction(ticketId: string, message: string) {
  const session = await requireSession();
  if (!message.trim()) return;

  // Create message + fetch ticket info in parallel
  const [msg, ticket] = await Promise.all([
    db.ticketMessage.create({
      data: { ticket_id: ticketId, sender_id: session.userId, message },
      select: { id: true },
    }),
    db.ticket.findUnique({
      where: { id: ticketId },
      select: { user_id: true, technician_id: true },
    }),
  ]);

  if (!ticket) return;

  const recipientId =
    session.userId === ticket.user_id ? ticket.technician_id : ticket.user_id;

  if (recipientId) {
    await db.notification.create({
      data: {
        user_id: recipientId,
        ticket_id: ticketId,
        type: "message",
        reference_id: msg.id,
      },
    });
  }
  // The message itself stays in the chat; the log records only that one was sent.
  await logActivity(session, "ticket.message", "Mengirim pesan di chat tiket.", { type: "ticket", id: ticketId });

  revalidatePath(`/customer/tickets/${ticketId}`);
  revalidatePath(`/technician/tickets/${ticketId}`);
}

// ─── Mark Messages Read ────────────────────────────────────────────────────
export async function markMessagesReadAction(ticketId: string) {
  const session = await requireSession();

  // Run both updateMany in parallel
  await Promise.all([
    db.ticketMessage.updateMany({
      where: {
        ticket_id: ticketId,
        is_read: false,
        sender_id: { not: session.userId },
      },
      data: { is_read: true },
    }),
    db.notification.updateMany({
      where: {
        user_id: session.userId,
        ticket_id: ticketId,
        type: "message",
        is_read: false,
      },
      data: { is_read: true },
    }),
  ]);
}

// ─── Upload Attachments ────────────────────────────────────────────────────
export async function uploadAttachmentsAction(ticketId: string, files: File[]) {
  // It had no session check at all: a server action is a public endpoint, so
  // anyone could store files against any ticket.
  const session = await requireSession();
  let stored = 0;
  // Upload all files to R2 in parallel
  await Promise.all(
    files.map(async (file) => {
      const ext = getExt(file.type, file.name);
      const path = `tickets/${ticketId}/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

      try {
        const publicUrl = await uploadToR2(file, path);
        const fileType = getFileType(file.type);

        await db.ticketAttachment.create({
          data: { ticket_id: ticketId, file_url: publicUrl, file_type: fileType },
        });
        stored++;
      } catch (err) {
        console.error("[R2 UPLOAD ERROR]", err);
      }
    })
  );
  if (stored > 0) {
    await logActivity(session, "ticket.attachment", `Mengunggah ${stored} lampiran.`, { type: "ticket", id: ticketId });
  }

  revalidatePath(`/customer/tickets/${ticketId}`);
}

// ─── Send Public (Anonymous) Message ───────────────────────────────────────
export async function sendPublicMessageAction(
  ticketId: string,
  shareToken: string,
  message: string,
  senderName: string
) {
  // Verify the share token matches to prevent abuse
  const ticket = await db.ticket.findUnique({
    where: { id: ticketId },
    select: { public_share_token: true, public_chat_enabled: true },
  });

  if (!ticket || ticket.public_share_token !== shareToken) {
    return { error: "Invalid ticket or share token" };
  }
  if (!ticket.public_chat_enabled) {
    return { error: "Chat is disabled for this ticket" };
  }

  await db.ticketMessage.create({
    data: {
      ticket_id: ticketId,
      sender_id: null,        // anonymous
      sender_name: senderName,
      message,
      is_read: false,
    },
  });

  revalidatePath(`/ticket/${shareToken}`);
  revalidatePath(`/admin/tickets/${ticketId}`);
  return { success: true };
}

// ─── Update Pickup Method ──────────────────────────────────────────────────
export async function updatePickupMethodAction(ticketId: string, pickupMethod: "self_pickup" | "courier") {
  const session = await requireSession();
  if (!isAdminRole(session.role) && session.role !== "Technician" && session.role !== "Sales") {
    return { error: "Unauthorized" };
  }

  // Server-side guard: courier is only allowed for pc_build tickets
  if (pickupMethod === "courier") {
    const ticket = await db.ticket.findUnique({
      where: { id: ticketId },
      select: { ticket_type: true },
    });
    if (!ticket) return { error: "Ticket not found" };
    if (ticket.ticket_type !== "pc_build") {
      return { error: "Courier delivery is only available for PC Build tickets." };
    }
  }

  await db.ticket.update({
    where: { id: ticketId },
    data: { pickup_method: pickupMethod },
  });
  await logActivity(
    session,
    "ticket.pickup",
    `Mengubah cara pengambilan menjadi ${pickupMethod === "courier" ? "kurir" : "ambil sendiri"}.`,
    { type: "ticket", id: ticketId },
  );

  revalidatePath(`/admin/tickets/${ticketId}`);
  revalidatePath(`/technician/tickets/${ticketId}`);
  return { success: true };
}

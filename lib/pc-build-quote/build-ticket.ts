/**
 * Which tickets are worked like a PC build, and what their photos are
 * (owner, 2026-12-17).
 *
 * A Rakit PC ticket, and an Upgrade on a Rakitan PC, carry three sets of
 * photos. A Rakit PC is always opened from the e-commerce quotation; an
 * Upgrade only when it brings MIN_UPGRADES_FOR_QUOTE items or more — a single
 * item is picked from the catalogue instead (owner, 2026-12-17):
 *
 *   1. Lampiran — at intake, at least MIN_BUILD_PHOTOS: the build as on the
 *      quotation and every component brought in (AttachmentKind build_photo).
 *   2. First Build — the components laid out BEFORE assembly. Required before
 *      work starts (`waiting → on_progress`), on both status actions.
 *   3. Selesai — sent with "Mark Done": the finished build, everything fitted.
 *      This is the cashier's "rakitan jadi" (lib/stock.ts).
 *
 * An Upgrade on a laptop, or on a device typed under "Lainnya" (a PC AIO), is
 * none of this: it is opened as before.
 *
 * Pure, so both forms, the server and the ticket pages read one copy.
 */

/** The device types that are a desktop PC — what makes an Upgrade a build ticket. */
export const PC_DEVICE_TYPES = ["PC_Office", "PC_Gaming"] as const;

const PC_DEVICES = new Set<string>(PC_DEVICE_TYPES);

/** A desktop PC, office or gaming. */
export function isPcDevice(deviceType: string | null | undefined): boolean {
  return Boolean(deviceType && PC_DEVICES.has(deviceType));
}

/** Worked like a PC build: from a quotation, with intake, first-build and finished photos. */
export function isBuildTicket(ticketType: string | null | undefined, deviceType: string | null | undefined): boolean {
  return ticketType === "pc_build" || (ticketType === "upgrade" && isPcDevice(deviceType));
}

/** An Upgrade on a Rakitan PC with this many upgrade items or more comes from a quotation. */
export const MIN_UPGRADES_FOR_QUOTE = 2;

/**
 * Whether the ticket must be opened from an e-commerce quotation: every Rakit
 * PC, and an Upgrade on a Rakitan PC bringing MIN_UPGRADES_FOR_QUOTE items or more.
 */
export function needsQuotation(
  ticketType: string | null | undefined,
  deviceType: string | null | undefined,
  upgradeCount: number,
): boolean {
  if (ticketType === "pc_build") return true;
  return ticketType === "upgrade" && isPcDevice(deviceType) && upgradeCount >= MIN_UPGRADES_FOR_QUOTE;
}

/** Intake photos of the build and its components, at least this many. */
export const MIN_BUILD_PHOTOS = 3;

export const UPGRADE_PC_NEEDS_QUOTE =
  `Upgrade Rakitan PC dengan ${MIN_UPGRADES_FOR_QUOTE} barang atau lebih wajib dibuat dari quotation. Masukkan kode quotation atau unggah PDF-nya, lalu centang setiap barang yang dibawa.`;

/** A one-item Upgrade on a Rakitan PC: one photo of the item is enough (owner, 2026-12-17). */
export const MIN_SINGLE_UPGRADE_PHOTOS = 1;

/** How many intake photos a build ticket needs: three, or one for a one-item Upgrade. */
export function minBuildPhotos(
  ticketType: string | null | undefined,
  deviceType: string | null | undefined,
  upgradeCount: number,
): number {
  return ticketType === "upgrade" && !needsQuotation(ticketType, deviceType, upgradeCount)
    ? MIN_SINGLE_UPGRADE_PHOTOS
    : MIN_BUILD_PHOTOS;
}

export function buildPhotosTooFew(min: number): string {
  return min <= MIN_SINGLE_UPGRADE_PHOTOS
    ? "Lampirkan minimal 1 foto barang upgrade yang dibawa."
    : `Lampirkan minimal ${min} foto: rakitannya dan setiap komponen atau barang yang dibawa.`;
}

export const BUILD_PHOTOS_TOO_FEW = buildPhotosTooFew(MIN_BUILD_PHOTOS);

export const FIRST_BUILD_BEFORE_START =
  "Upload dulu Foto Sebelum Dirakit (First Build): semua komponen disusun sebelum dirakit. Setelah itu baru bisa mulai kerja.";

/** An Upgrade on a Rakitan PC: its assembly fee is set by the technician before work starts. */
export const ASSEMBLY_PRICE_BEFORE_START =
  "Isi dulu harga Jasa Rakit PC di Rincian Biaya. Harga jasa rakit upgrade ditentukan teknisi, bukan dari quotation. Setelah itu baru bisa mulai kerja.";

/**
 * Sales and the RMA desk do not open Upgrade tickets (owner, 2026-12-17):
 * an Upgrade is taken in by a technician or an administrator.
 */
export function mayCreateUpgrade(role: string | null | undefined): boolean {
  return role !== "Sales" && role !== "RMA";
}

export const UPGRADE_NOT_FOR_ROLE = "Tiket Upgrade dibuat oleh teknisi atau admin, bukan dari akun Sales atau RMA.";

/** The longest typed device kind for an Upgrade under "Lainnya", e.g. "PC AIO". */
export const MAX_DEVICE_TYPE_OTHER = 60;

/**
 * What each set of photos is, as told on screen — one copy, so the form, the
 * photo card and the done dialog say the same thing.
 */
export const BUILD_PHOTO_GUIDE = {
  intake: {
    title: "Lampiran: foto rakitan & komponen",
    text: `Minimal ${MIN_BUILD_PHOTOS} foto: rakitannya (sesuai quotation bila ada) dan foto setiap komponen atau barang yang dibawa/dipakai.`,
  },
  intakeSingleUpgrade: {
    title: "Lampiran: foto barang upgrade",
    text: `Minimal ${MIN_SINGLE_UPGRADE_PHOTOS} foto barang upgrade yang dibawa.`,
  },
  firstBuild: {
    title: "Foto Sebelum Dirakit (First Build)",
    text: "Semua komponen disusun/dijejerkan sebelum dirakit. Wajib diupload sebelum Start Work.",
  },
  done: {
    title: "Foto Rakitan Selesai",
    text: "Rakitan yang sudah jadi, semua komponen terpasang. Dikirim saat Mark Done dan dipakai kasir sebagai foto rakitan jadi.",
  },
} as const;

/**
 * The guide for a ticket's intake photos, or null when the ticket is not a
 * build ticket — a one-item Upgrade asks for one photo, the rest for three.
 */
export function intakePhotoGuide(
  ticketType: string | null | undefined,
  deviceType: string | null | undefined,
  upgradeCount: number,
): { title: string; text: string } | null {
  if (!isBuildTicket(ticketType, deviceType)) return null;
  return minBuildPhotos(ticketType, deviceType, upgradeCount) === MIN_SINGLE_UPGRADE_PHOTOS
    ? BUILD_PHOTO_GUIDE.intakeSingleUpgrade
    : BUILD_PHOTO_GUIDE.intake;
}

/** The device as shown on a ticket: the kind typed under "Lainnya" when there is one. */
export function deviceTypeText(deviceType: string, deviceTypeOther?: string | null): string {
  return deviceTypeOther?.trim() ? deviceTypeOther.trim() : deviceType.replace(/_/g, " ");
}

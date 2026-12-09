import "server-only";

import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { cleanVendorName } from "@/lib/rma/vendor";

// ─── The vendor a claim goes to ────────────────────────────────────────────
export type ClaimVendor = { id: string; name: string; markClaims: boolean } | { id: null; name: string };

/**
 * Picked from the vendor list (`vendor_id`), or typed (`vendor_name`) when it
 * is not there yet. A typed name is matched to a vendor already on the list
 * the way the unique index compares names — case-insensitively, after
 * collapsing whitespace — so "ASUS SERVICE CENTER" lands on "Asus Service
 * Center" instead of becoming a second vendor. Nothing is written here: a new
 * vendor is created only once the transition has passed its checks.
 */
export async function resolveClaimVendor(formData: FormData): Promise<{ error: string } | ClaimVendor | null> {
  const id = ((formData.get("vendor_id") as string | null) || "").trim();
  if (id) {
    const vendor = await db.vendor.findUnique({
      where: { id },
      select: { id: true, name: true, is_active: true, handles_claims: true },
    });
    if (!vendor || !vendor.is_active) return { error: "Vendor tidak ditemukan atau sudah nonaktif." };
    if (!vendor.handles_claims) {
      return {
        error: `${vendor.name} tidak ditandai menerima klaim garansi. Centang perannya di Daftar Vendor bila keliru.`,
      };
    }
    return { id: vendor.id, name: vendor.name, markClaims: false };
  }

  const typed = cleanVendorName((formData.get("vendor_name") as string | null) || "");
  if (!typed) return null;
  if (typed.length > 191) return { error: "Nama vendor terlalu panjang." };
  const existing = await db.vendor.findUnique({
    where: { name: typed },
    select: { id: true, name: true, is_active: true, handles_claims: true },
  });
  if (!existing) return { id: null, name: typed };
  if (!existing.is_active) {
    return {
      error: `Vendor "${existing.name}" sudah dinonaktifkan di Daftar Vendor. Aktifkan lagi di sana bila masih dipakai.`,
    };
  }
  // The desk is saying this vendor takes claims; the list learns it.
  return { id: existing.id, name: existing.name, markClaims: !existing.handles_claims };
}

/** Writes what resolveClaimVendor decided, and returns the vendor's id. */
export async function claimVendorId(vendor: ClaimVendor): Promise<string> {
  if (vendor.id !== null) {
    if (vendor.markClaims) {
      await db.vendor.update({ where: { id: vendor.id }, data: { handles_claims: true } });
    }
    return vendor.id;
  }
  try {
    const created = await db.vendor.create({
      data: { name: vendor.name, handles_claims: true },
      select: { id: true },
    });
    return created.id;
  } catch (err) {
    // Someone added the same name a moment ago: use theirs.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const again = await db.vendor.findUnique({ where: { name: vendor.name }, select: { id: true } });
      if (again) return again.id;
    }
    throw err;
  }
}


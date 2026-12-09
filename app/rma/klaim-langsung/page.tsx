import { notFound } from "next/navigation";
import { requirePage } from "@/lib/page-access";
import { db } from "@/lib/db";
import { accessFor } from "@/lib/access-server";
import { canActOnRma } from "@/lib/rma/state-machine";
import { isCatalogConfigured } from "@/lib/catalog/hns-data";
import { requestNow } from "@/lib/clock";
import { wibDay } from "@/lib/rma/direct-claim";
import { PageHeader } from "@/components/app/PageHeader";
import DirectClaimForm from "./DirectClaimForm";

export const metadata = { title: "Klaim Langsung — HNS IT Center" };

/**
 * Klaim langsung (owner, 2026-12-09): the RMA desk records a warranty claim
 * itself, without a technician — the claims still in progress in the desk's
 * old spreadsheet, or a stock unit found faulty in the warehouse.
 * Rules: lib/rma/direct-claim.ts; writing: app/actions/rma-direct-claim.ts.
 */
export default async function DirectClaimPage() {
  const session = await requirePage("page_rma_direct_claim");
  // The page is granted per role, but only the roles that drive a case may save one.
  if (!canActOnRma(session.role)) notFound();

  const [access, stores, vendors] = await Promise.all([
    accessFor(session.userId),
    // The shops, plus Gudang Klaim (inactive, so not offered at intake).
    db.storeLocation.findMany({
      where: { OR: [{ is_active: true }, { code: "GKL" }] },
      select: { id: true, name: true, code: true },
      orderBy: { name: "asc" },
    }),
    db.vendor.findMany({ where: { is_active: true, handles_claims: true }, select: { name: true }, orderBy: { name: "asc" } }),
  ]);
  const unknownStore = stores.find((s) => s.code === "GKL") ?? null;

  return (
    <div data-slot="direct-claim-page" className="flex flex-col gap-6">
      <PageHeader
        title="Klaim Langsung"
        description="Catat klaim garansi langsung di meja RMA, tanpa pemeriksaan teknisi: klaim lama yang masih berjalan, atau unit stok yang ketahuan rusak di gudang. Hanya tahap dan nama barang yang wajib; sisanya bisa dilengkapi nanti dari halaman case."
      />
      <DirectClaimForm
        stores={stores.filter((s) => s.code !== "GKL").map(({ id, name }) => ({ id, name }))}
        unknownStoreName={unknownStore?.name ?? null}
        vendorNames={vendors.map((v) => v.name)}
        mayBackdate={access.can("rma_backdate")}
        today={wibDay(requestNow())}
        catalogEnabled={isCatalogConfigured()}
      />
    </div>
  );
}

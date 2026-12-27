import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { db } from "@/lib/db";
import { requestNow } from "@/lib/clock";
import { loadAwayToday } from "@/lib/schedule-server";
import { requireRole } from "@/lib/session";
import CreateTicketForm from "@/app/technician/tickets/create/CreateTicketForm";
import { PageHeader } from "@/components/app/PageHeader";
import { isCatalogConfigured } from "@/lib/catalog/hns-data";
import { isEcommerceConfigured } from "@/lib/ecommerce/quotes";

export const metadata = { title: "Create Ticket (form lama) — HNS IT Center" };

export default async function AdminCreateTicketPage() {
  await requireRole("Administrator");

  const storeLocations = await db.storeLocation.findMany({ where: { is_active: true } });
  const technicians = await db.user.findMany({ where: { role: "Technician" }, select: { id: true, name: true, store_assignments: { select: { store_id: true } } } });
  const sales = await db.user.findMany({ where: { role: "Sales" }, select: { id: true, name: true } });
  const upgrades = await db.upgrade.findMany();

  const away = await loadAwayToday(requestNow());

  return (
    <div data-slot="create-ticket-page" className="flex flex-col gap-6">
      <PageHeader
        title="Create New Ticket"
        description="Create a service ticket on behalf of a customer."
        actions={
          <Link href="/admin/tickets/create" className={buttonVariants({ variant: "outline" })}>
            Pakai form baru
          </Link>
        }
      />

      <CreateTicketForm 
        storeLocations={storeLocations}
        technicians={technicians}
        away={away}
        sales={sales}
        upgrades={upgrades}
        catalogEnabled={isCatalogConfigured()}
        quoteApiEnabled={isEcommerceConfigured()}
      />
    </div>
  );
}

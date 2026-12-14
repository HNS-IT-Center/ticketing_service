import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/session";
import { mayRunOwnerTools } from "@/lib/admin-roles";
import { readScopes } from "@/lib/api-clients/scopes";
import { REQUESTS_PER_MINUTE } from "@/lib/api-clients/auth";
import { UsersAccessHeader } from "@/components/users/UsersAccessTabs";
import { ApiClientManager, type ApiClientRow } from "./ApiClientManager";

export const metadata = { title: "Integrasi API — HNS IT Center" };

/**
 * Pengguna & Akses → Integrasi API (2026-12-14): the systems that read this
 * app through /api/v1, first of them HRIS. Same door as Role & Izin.
 */
export default async function ApiClientsPage() {
  const session = await requireRole("Administrator");
  if (!mayRunOwnerTools(session.role)) redirect("/unauthorized");

  const clients = await db.apiClient.findMany({
    orderBy: [{ revoked_at: "asc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      token_prefix: true,
      scopes: true,
      created_by_name: true,
      created_at: true,
      rotated_at: true,
      revoked_at: true,
      last_used_at: true,
    },
  });
  const rows: ApiClientRow[] = clients.map((c) => ({
    id: c.id,
    name: c.name,
    tokenPrefix: c.token_prefix,
    scopes: readScopes(c.scopes),
    createdBy: c.created_by_name,
    createdAt: c.created_at.toISOString(),
    rotatedAt: c.rotated_at?.toISOString() ?? null,
    revokedAt: c.revoked_at?.toISOString() ?? null,
    lastUsedAt: c.last_used_at?.toISOString() ?? null,
  }));

  return (
    <div data-slot="admin-api-clients" className="flex flex-col gap-5">
      <UsersAccessHeader
        active="api"
        description={`Sistem lain yang membaca data aplikasi ini lewat /api/v1. Token tampil sekali saat dibuat; yang disimpan hanya sidik (hash)-nya. Maks. ${REQUESTS_PER_MINUTE} permintaan per menit per client.`}
      />
      <ApiClientManager clients={rows} />
    </div>
  );
}

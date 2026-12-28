"use server";

import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { requireRole } from "@/lib/session";
import { mayRunOwnerTools } from "@/lib/admin-roles";
import { logActivity } from "@/lib/activity";
import { API_SCOPE_INFO, readApiClientForm, readScopeForm, readScopes } from "@/lib/api-clients/scopes";
import { generateApiToken, hashApiToken, tokenDisplayPrefix } from "@/lib/api-clients/token";

/**
 * Pengguna & Akses → Integrasi API (2026-12-14): clients that read this app
 * through /api/v1, made, re-scoped, re-keyed and revoked by the Owner or an
 * Administrator — the same people who run Role & Izin.
 *
 * A token leaves the server only in the result of create and rotate, once.
 * It is never stored (only its SHA-256) and never written to the activity log.
 */

type TokenResult = { success: true; id: string; token: string } | { error: string };
type Result = { success: true } | { error: string };

const PATH = "/admin/settings/api-clients";

async function requireApiAdmin() {
  const session = await requireRole("Administrator");
  if (!mayRunOwnerTools(session.role)) throw new Error("Unauthorized");
  return session;
}

export async function createApiClientAction(formData: FormData): Promise<TokenResult> {
  const session = await requireApiAdmin();
  const form = readApiClientForm(formData.get("name"), formData.getAll("scopes"));
  if (!form.ok) return { error: form.error };

  const token = generateApiToken();
  try {
    const client = await db.apiClient.create({
      data: {
        name: form.name,
        token_hash: hashApiToken(token),
        token_prefix: tokenDisplayPrefix(token),
        scopes: form.scopes,
        created_by_id: session.userId,
        created_by_name: session.name,
      },
      select: { id: true },
    });
    await logActivity(
      session,
      "api_client.create",
      `Membuat client API ${form.name} dengan izin ${form.scopes.map((s) => API_SCOPE_INFO[s].label).join(", ")}.`,
      { type: "api_client", id: client.id, label: form.name },
    );
    revalidatePath(PATH);
    return { success: true, id: client.id, token };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { error: "Sudah ada client dengan nama itu." };
    }
    throw e;
  }
}

/**
 * A new token for the client; the old one stops working at once. Also brings
 * a revoked client back, with a token nobody has seen yet.
 */
export async function rotateApiClientAction(clientId: string): Promise<TokenResult> {
  const session = await requireApiAdmin();
  const client = await db.apiClient.findUnique({ where: { id: clientId }, select: { id: true, name: true, revoked_at: true } });
  if (!client) return { error: "Client tidak ditemukan." };

  const token = generateApiToken();
  await db.apiClient.update({
    where: { id: client.id },
    data: { token_hash: hashApiToken(token), token_prefix: tokenDisplayPrefix(token), rotated_at: new Date(), revoked_at: null },
  });
  await logActivity(
    session,
    "api_client.rotate",
    client.revoked_at
      ? `Mengaktifkan lagi client API ${client.name} dengan token baru.`
      : `Mengganti token client API ${client.name}; token lama tidak berlaku lagi.`,
    { type: "api_client", id: client.id, label: client.name },
  );
  revalidatePath(PATH);
  return { success: true, id: client.id, token };
}

/**
 * What the client may read, changed in place: its token keeps working, so the
 * system on the other side needs nothing new (2026-12-28; before this a new
 * scope meant a new client).
 */
export async function updateApiClientScopesAction(clientId: string, formData: FormData): Promise<Result> {
  const session = await requireApiAdmin();
  const form = readScopeForm(formData.getAll("scopes"));
  if (!form.ok) return { error: form.error };
  const client = await db.apiClient.findUnique({ where: { id: clientId }, select: { id: true, name: true, scopes: true, revoked_at: true } });
  if (!client) return { error: "Client tidak ditemukan." };
  if (client.revoked_at) return { error: "Client ini sudah dicabut. Aktifkan dulu, lalu ubah izinnya." };
  const before = readScopes(client.scopes);
  if (before.join() === form.scopes.join()) return { success: true };

  await db.apiClient.update({ where: { id: client.id }, data: { scopes: form.scopes } });
  const names = (scopes: typeof before) => scopes.map((s) => API_SCOPE_INFO[s].label).join(", ") || "tanpa izin";
  await logActivity(
    session,
    "api_client.scopes",
    `Mengubah izin client API ${client.name}: ${names(before)} menjadi ${names(form.scopes)}. Tokennya tetap.`,
    { type: "api_client", id: client.id, label: client.name },
  );
  revalidatePath(PATH);
  return { success: true };
}

export async function revokeApiClientAction(clientId: string): Promise<Result> {
  const session = await requireApiAdmin();
  const client = await db.apiClient.findUnique({ where: { id: clientId }, select: { id: true, name: true, scopes: true } });
  if (!client) return { error: "Client tidak ditemukan." };
  // Conditional: revoking twice records it once.
  const done = await db.apiClient.updateMany({ where: { id: client.id, revoked_at: null }, data: { revoked_at: new Date() } });
  if (done.count === 0) return { error: "Client ini sudah dicabut." };
  await logActivity(
    session,
    "api_client.revoke",
    `Mencabut client API ${client.name} (${readScopes(client.scopes).length} izin); tokennya tidak berlaku lagi.`,
    { type: "api_client", id: client.id, label: client.name },
  );
  revalidatePath(PATH);
  return { success: true };
}

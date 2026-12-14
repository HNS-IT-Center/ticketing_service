import "server-only";
import { db } from "@/lib/db";
import { createRateLimiter } from "./rate-limit";
import { bearerToken, readScopes, type ApiScope } from "./scopes";
import { hashApiToken } from "./token";

/**
 * The door of every /api/v1 route. `proxy.ts` lets /api through, so this is
 * the only check. In order:
 *
 *   401  no token, an unknown token, a revoked one, or one since replaced
 *   403  the client lacks the route's scope
 *   429  over REQUESTS_PER_MINUTE (with Retry-After)
 *
 * The token is looked up by its SHA-256 through the unique index, so the token
 * itself is never compared, stored or logged. Every refusal reads the same
 * for "unknown" and "revoked": a caller learns nothing about which tokens
 * exist.
 */

export const REQUESTS_PER_MINUTE = 60;
const limiter = createRateLimiter({ limit: REQUESTS_PER_MINUTE, windowMs: 60_000 });
/** last_used_at is written at most this often, so a busy client is not a write per request. */
const LAST_USED_EVERY_MS = 60_000;

export const API_HEADERS = { "Cache-Control": "no-store" };

export function apiJson(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...API_HEADERS, ...headers } });
}

export type ApiCaller = { id: string; name: string };

export async function authorizeApiRequest(
  request: Request,
  scope: ApiScope,
  now: number = Date.now(),
): Promise<{ ok: true; client: ApiCaller } | { ok: false; response: Response }> {
  const token = bearerToken(request.headers.get("authorization"));
  const unauthorized = { ok: false as const, response: apiJson({ error: "Token tidak valid." }, 401, { "WWW-Authenticate": "Bearer" }) };
  if (!token) return unauthorized;

  const client = await db.apiClient.findUnique({
    where: { token_hash: hashApiToken(token) },
    select: { id: true, name: true, scopes: true, revoked_at: true, last_used_at: true },
  });
  if (!client || client.revoked_at) return unauthorized;
  if (!readScopes(client.scopes).includes(scope)) {
    return { ok: false, response: apiJson({ error: "Client ini tidak punya izin untuk data ini." }, 403) };
  }

  const rate = limiter.check(client.id, now);
  if (!rate.ok) {
    return {
      ok: false,
      response: apiJson({ error: "Terlalu banyak permintaan. Coba lagi sebentar." }, 429, { "Retry-After": String(rate.retryAfterSeconds) }),
    };
  }

  if (!client.last_used_at || now - client.last_used_at.getTime() >= LAST_USED_EVERY_MS) {
    // Conditional, so two requests in the same minute write once; never fails the request.
    await db.apiClient
      .updateMany({
        where: { id: client.id, OR: [{ last_used_at: null }, { last_used_at: { lt: new Date(now - LAST_USED_EVERY_MS) } }] },
        data: { last_used_at: new Date(now) },
      })
      .catch((err: unknown) => console.error("[api] last_used_at", client.name, err instanceof Error ? err.name : "error"));
  }
  return { ok: true, client: { id: client.id, name: client.name } };
}

/** For tests: forget every client's recent requests. */
export function resetApiRateLimits(): void {
  limiter.reset();
}

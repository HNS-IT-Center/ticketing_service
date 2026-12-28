/**
 * The parts of the API client model a browser may import too (the Integrasi
 * API form): scopes, the create form's check, and reading a Bearer header.
 * No node:crypto here; tokens are made and hashed in ./token.ts.
 */

/** What a client may read. One entry per endpoint family. */
export const API_SCOPES = ["hris.kpi", "report.daily"] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export const API_SCOPE_INFO: Record<ApiScope, { label: string; hint: string }> = {
  "hris.kpi": {
    label: "KPI teknisi (HRIS)",
    hint: "GET /api/v1/technician-kpi: jumlah jasa, omzet jasa, poin dan target per teknisi per bulan. Tanpa data pelanggan.",
  },
  "report.daily": {
    label: "Laporan harian teknisi (Web Data)",
    hint: "GET /api/v1/technician-daily: tiket yang dikerjakan tiap teknisi per hari (kode tiket, unit, jasa, jam). Tanpa nama, nomor, atau alamat pelanggan dan tanpa harga.",
  },
};

export function isApiScope(value: unknown): value is ApiScope {
  return typeof value === "string" && (API_SCOPES as readonly string[]).includes(value);
}

/** The scopes stored on a client; anything unknown is ignored, never trusted. */
export function readScopes(stored: unknown): ApiScope[] {
  if (!Array.isArray(stored)) return [];
  return API_SCOPES.filter((s) => stored.includes(s));
}

/** The token from `Authorization: Bearer <token>`, or null. */
export function bearerToken(header: string | null | undefined): string | null {
  const token = header?.match(/^Bearer\s+(\S+)\s*$/i)?.[1];
  return token && token.length <= 256 ? token : null;
}

export const MAX_CLIENT_NAME = 80;

/** Scopes ticked in a form: at least one, unknown ones ignored. */
export function readScopeForm(scopes: unknown[]): { ok: true; scopes: ApiScope[] } | { ok: false; error: string } {
  const picked = API_SCOPES.filter((s) => scopes.includes(s));
  if (picked.length === 0) return { ok: false, error: "Pilih minimal satu izin." };
  return { ok: true, scopes: picked };
}

/** The create form, checked. */
export function readApiClientForm(
  name: unknown,
  scopes: unknown[],
): { ok: true; name: string; scopes: ApiScope[] } | { ok: false; error: string } {
  const clean = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
  if (!clean) return { ok: false, error: "Isi nama client, misalnya HRIS." };
  if (clean.length > MAX_CLIENT_NAME) return { ok: false, error: `Nama client paling panjang ${MAX_CLIENT_NAME} karakter.` };
  const picked = readScopeForm(scopes);
  if (!picked.ok) return picked;
  return { ok: true, name: clean, scopes: picked.scopes };
}

import type { NextRequest } from "next/server";
import { apiJson, authorizeApiRequest } from "@/lib/api-clients/auth";
import { kpiPage, parseKpiMonth, parseKpiPaging } from "@/lib/hris/technician-kpi";
import { loadKpiRows } from "@/lib/hris/technician-kpi-server";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/technician-kpi?month=YYYY-MM[&page=1&limit=100]
 * Authorization: Bearer <token of a client with hris.kpi>
 *
 * Technician KPI for HRIS: per technician, the month's jobs, takings and
 * points with their targets — the Target Teknisi report's own figures. Read
 * only; nothing about customers, tickets or prices per line.
 *
 *   200 { meta, data }        400 bad month / page / limit
 *   401 no or bad token       403 no hris.kpi        429 too many requests
 *
 * Figures and tokens are never logged.
 */
export async function GET(request: NextRequest) {
  const now = Date.now();
  const auth = await authorizeApiRequest(request, "hris.kpi", now);
  if (!auth.ok) return auth.response;

  const params = request.nextUrl.searchParams;
  const month = parseKpiMonth(params.get("month"), now);
  if (!month.ok) return apiJson({ error: month.error }, 400);
  const paging = parseKpiPaging(params.get("page"), params.get("limit"));
  if (!paging.ok) return apiJson({ error: paging.error }, 400);

  try {
    const rows = await loadKpiRows(month.value.month);
    return apiJson(kpiPage(rows, month.value, paging.page, paging.limit, now), 200);
  } catch (err) {
    console.error("[api/v1/technician-kpi]", auth.client.name, month.value.month, err instanceof Error ? err.message : err);
    return apiJson({ error: "Data KPI sedang tidak bisa dibaca. Coba lagi nanti." }, 500);
  }
}

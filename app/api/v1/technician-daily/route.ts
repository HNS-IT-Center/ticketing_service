import type { NextRequest } from "next/server";
import { apiJson, authorizeApiRequest } from "@/lib/api-clients/auth";
import { dailyPage, parseDailyRange } from "@/lib/hris/technician-daily";
import { loadDailyRows } from "@/lib/hris/technician-daily-server";
import { parseKpiPaging } from "@/lib/hris/technician-kpi";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/technician-daily?from=YYYY-MM-DD&to=YYYY-MM-DD[&page=1&limit=100]
 * Authorization: Bearer <token of a client with report.daily>
 *
 * The Daily Report of data.hnsitcenter.id: per technician and WIB day, the
 * tickets they started, paused, resumed, finished or handed to RMA. Read only.
 * Ticket codes, units and job names; nothing about customers, no reasons
 * typed by hand, no prices. A separate scope from hris.kpi, which promises
 * its readers no ticket codes at all.
 *
 *   200 { meta, data }        400 bad from / to / page / limit
 *   401 no or bad token       403 no report.daily     429 too many requests
 *
 * Rows and tokens are never logged.
 */
export async function GET(request: NextRequest) {
  const now = Date.now();
  const auth = await authorizeApiRequest(request, "report.daily", now);
  if (!auth.ok) return auth.response;

  const params = request.nextUrl.searchParams;
  const range = parseDailyRange(params.get("from"), params.get("to"), now);
  if (!range.ok) return apiJson({ error: range.error }, 400);
  const paging = parseKpiPaging(params.get("page"), params.get("limit"));
  if (!paging.ok) return apiJson({ error: paging.error }, 400);

  try {
    const rows = await loadDailyRows(range.value);
    return apiJson(dailyPage(rows, range.value, paging.page, paging.limit, now), 200);
  } catch (err) {
    console.error("[api/v1/technician-daily]", auth.client.name, range.value.from, range.value.to, err instanceof Error ? err.message : err);
    return apiJson({ error: "Laporan harian sedang tidak bisa dibaca. Coba lagi nanti." }, 500);
  }
}

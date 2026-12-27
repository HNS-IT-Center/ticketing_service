import "server-only";
import { db } from "@/lib/db";
import { matchPeople, readKind, readSchedulePage, scheduleRange, type HrisDay, type HrisPerson } from "./schedule";

/**
 * Pulling the technicians' schedule from HRIS into HrisScheduleDay. Off while
 * HRIS_API_TOKEN is unset. Server only; the token and what people are away for
 * are never logged or kept.
 *
 * All or nothing: every page is read and checked before a day is written, so
 * a failed pull leaves the last good copy in use.
 */
const TIMEOUT_MS = 15_000;
const MAX_PAGES = 20;
const SYNC_ID = "schedule";
/** Hourly; a little under, so a tick that lands early still counts. */
const EVERY_MS = 55 * 60_000;

function settings(): { base: string; token: string } | null {
  const token = process.env.HRIS_API_TOKEN?.trim();
  const base = (process.env.HRIS_API_URL?.trim() || "https://absensi.hnsitcenter.id").replace(/\/+$/, "");
  return token ? { base, token } : null;
}
export const isHrisConfigured = () => settings() !== null;

type Fetched = { ok: true; people: HrisPerson[] } | { ok: false; error: string };

async function fetchPeople(s: { base: string; token: string }, range: { from: string; to: string }): Promise<Fetched> {
  const people: HrisPerson[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    let res: Response;
    try {
      res = await fetch(`${s.base}/api/v1/schedule?from=${range.from}&to=${range.to}&page=${page}`, {
        headers: { Authorization: `Bearer ${s.token}`, Accept: "application/json" },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return { ok: false, error: "HRIS tidak bisa dihubungi." };
    }
    if (res.status === 401) return { ok: false, error: "Token HRIS ditolak (401). Periksa HRIS_API_TOKEN." };
    if (res.status === 403) return { ok: false, error: "Token HRIS tidak punya izin schedule.read (403)." };
    if (res.status === 429) return { ok: false, error: "HRIS membatasi permintaan (429). Dicoba lagi nanti." };
    if (!res.ok) return { ok: false, error: `HRIS menjawab error (${res.status}).` };
    const read = readSchedulePage(await res.json().catch(() => null));
    if (!read) return { ok: false, error: "Jawaban HRIS tidak sesuai kontrak; data lama tetap dipakai." };
    people.push(...read.people);
    if (!read.hasMore) {
      if (people.length !== read.total) return { ok: false, error: "Jumlah karyawan dari HRIS tidak lengkap; data lama tetap dipakai." };
      return { ok: true, people };
    }
  }
  return { ok: false, error: "Jawaban HRIS terlalu panjang; data lama tetap dipakai." };
}

export type SyncResult = { ok: true; matched: number; technicians: number } | { ok: false; error: string };

/** Pull now. Never throws; the outcome is also stored for the admin page. */
export async function syncHrisSchedule(now: number): Promise<SyncResult> {
  const s = settings();
  if (!s) return { ok: false, error: "HRIS_API_TOKEN belum dipasang di server." };
  await db.hrisScheduleSync.upsert({
    where: { id: SYNC_ID },
    create: { id: SYNC_ID, last_attempt_at: new Date(now) },
    update: { last_attempt_at: new Date(now) },
  });
  const fail = async (error: string): Promise<SyncResult> => {
    await db.hrisScheduleSync.update({ where: { id: SYNC_ID }, data: { last_error: error } });
    return { ok: false, error };
  };

  const fetched = await fetchPeople(s, scheduleRange(now));
  if (!fetched.ok) return fail(fetched.error);

  try {
    const technicians = await db.user.findMany({
      // Deactivated ones too: who left mid-month still has a target for that month.
      where: { role: "Technician" },
      select: { id: true, email: true, sso_sub: true },
    });
    const matched = matchPeople(technicians.map((t) => ({ id: t.id, email: t.email, ssoSub: t.sso_sub })), fetched.people);
    const rows = [...matched].flatMap(([technician_id, p]) =>
      p.days.map((d) => ({
        technician_id,
        date: new Date(`${d.date}T00:00:00Z`),
        kind: d.kind as string,
        shift_name: d.shift?.name ?? null,
        shift_start: d.shift?.start ?? null,
        shift_end: d.shift?.end ?? null,
        half_day: d.halfDay ?? false,
      })),
    );
    await db.$transaction([
      ...[...matched].flatMap(([technician_id, p]) =>
        p.days.length
          ? [db.hrisScheduleDay.deleteMany({ where: { technician_id, date: { in: p.days.map((d) => new Date(`${d.date}T00:00:00Z`)) } } })]
          : [],
      ),
      db.hrisScheduleDay.createMany({ data: rows }),
      db.hrisScheduleSync.update({ where: { id: SYNC_ID }, data: { last_success_at: new Date(now), last_error: null } }),
    ]);
    return { ok: true, matched: matched.size, technicians: technicians.length };
  } catch (err) {
    console.error("[HRIS SCHEDULE] store failed", err instanceof Error ? err.message : err);
    return fail("Jadwal HRIS gagal disimpan; data lama tetap dipakai.");
  }
}

/** The hourly pull. Quiet when off, or when the last attempt is recent. */
export async function syncHrisScheduleIfDue(now: number): Promise<void> {
  if (!isHrisConfigured()) return;
  const state = await loadHrisSyncState();
  if (state?.last_attempt_at && now - state.last_attempt_at.getTime() < EVERY_MS) return;
  await syncHrisSchedule(now);
}

export const loadHrisSyncState = () => db.hrisScheduleSync.findUnique({ where: { id: SYNC_ID } });

/** The first month whose targets use HRIS leave; null = this app's own. */
export async function saveHrisSourceMonth(month: string | null): Promise<void> {
  await db.hrisScheduleSync.upsert({
    where: { id: SYNC_ID },
    create: { id: SYNC_ID, use_from_month: month },
    update: { use_from_month: month },
  });
}

/** One source per month, never mixed. */
export async function usesHrisLeave(month: string): Promise<boolean> {
  const from = (await loadHrisSyncState())?.use_from_month;
  return Boolean(from && month >= from);
}

/** The stored days of these technicians in a month. Someone HRIS does not know is absent from the map. */
export async function loadHrisDays(technicianIds: string[], month: string): Promise<Map<string, HrisDay[]>> {
  const [y, m] = month.split("-").map(Number);
  return loadHrisDaysBetween(technicianIds, new Date(Date.UTC(y, m - 1, 1)), new Date(Date.UTC(y, m, 0)));
}

/** The same between two dates, both included. */
export async function loadHrisDaysBetween(technicianIds: string[], from: Date, to: Date): Promise<Map<string, HrisDay[]>> {
  const out = new Map<string, HrisDay[]>();
  if (technicianIds.length === 0) return out;
  const rows = await db.hrisScheduleDay.findMany({
    where: { technician_id: { in: technicianIds }, date: { gte: from, lte: to } },
    orderBy: { date: "asc" },
  });
  for (const r of rows) {
    const kind = readKind(r.kind);
    if (!kind) continue;
    const list = out.get(r.technician_id) ?? [];
    list.push({
      date: r.date.toISOString().slice(0, 10),
      kind,
      ...(r.shift_start && r.shift_end ? { shift: { name: r.shift_name, start: r.shift_start, end: r.shift_end } } : {}),
      ...(r.half_day ? { halfDay: true } : {}),
    });
    out.set(r.technician_id, list);
  }
  return out;
}

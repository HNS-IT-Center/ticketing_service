import "server-only";
import { db } from "@/lib/db";

/**
 * Database changes this build needs that the database does not have.
 *
 * Migrations reach production as SQL run by hand on the VPS, before the push.
 * On 1 January 2027 that step turned out to have been missed for
 * `TicketNumberCounter`: the code had been live for five days without a sign,
 * and then no ticket could be created for a day and a half. So the app now
 * compares for itself: the migrations it was built with (next.config.ts reads
 * the folder into APP_MIGRATIONS) against the rows of `_prisma_migrations`.
 *
 * Shown to administrators on every page (components/layout/MigrationBanner),
 * in `GET /api/health?db=1`, and in the server log at startup.
 */
const MIGRATION_NAME = /^\d{14}_/;

/** The migrations this build was made with, oldest first; empty when unknown (tests). */
export function buildMigrations(raw: string | undefined = process.env.APP_MIGRATIONS): string[] {
  return (raw ?? "").split(",").filter((n) => MIGRATION_NAME.test(n)).sort();
}

/** What the build needs and the database has not recorded. Extra rows in the database are fine: an older build. */
export function missingMigrations(expected: readonly string[], applied: readonly string[]): string[] {
  const done = new Set(applied);
  return expected.filter((n) => !done.has(n));
}

/** While something is missing, look again this often, so the warning goes away soon after the SQL is run. */
const RECHECK_MS = 30_000;
let last: { at: number; missing: string[] } | null = null;

/**
 * The missing migrations; null when it cannot be told (no list in the build,
 * or the table cannot be read). Once nothing is missing the answer holds for
 * the life of the process — only a new build needs more — so this costs one
 * query per start. Never throws: a page must not fail over its own warning.
 */
export async function loadMissingMigrations(now: number = Date.now(), expected: readonly string[] = buildMigrations()): Promise<string[] | null> {
  if (expected.length === 0) return null;
  if (last && (last.missing.length === 0 || now - last.at < RECHECK_MS)) return last.missing;
  try {
    const rows = await db.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    last = { at: now, missing: missingMigrations(expected, rows.map((r) => r.migration_name)) };
    return last.missing;
  } catch (err) {
    console.error("[migrations] cannot read _prisma_migrations:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** Once at startup, so the container's log says it too. */
export async function logMissingMigrations(): Promise<void> {
  const missing = await loadMissingMigrations();
  if (missing && missing.length > 0) console.error(`[migrations] ${missing.length} not applied to this database: ${missing.join(", ")}`);
}

/** For tests: forget the last answer. */
export function resetMissingMigrations(): void {
  last = null;
}

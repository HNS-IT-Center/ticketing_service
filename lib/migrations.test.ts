import { readdirSync } from "node:fs";
import path from "node:path";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { db } from "@/lib/db";
import nextConfig from "../next.config";
import { buildMigrations, loadMissingMigrations, logMissingMigrations, missingMigrations, resetMissingMigrations } from "./migrations";

const COUNTER = "20261226090000_ticket_number_counter";
const INVENTED = "20991231000000_not_yet_run";
const folder = readdirSync(path.join(process.cwd(), "prisma", "migrations")).filter((n) => n !== "migration_lock.toml").sort();

beforeEach(() => resetMissingMigrations());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetMissingMigrations();
});

describe("the list a build carries", () => {
  it("is every migration in the folder, by next.config", () => {
    expect(buildMigrations(nextConfig.env?.APP_MIGRATIONS)).toEqual(folder);
    expect(folder).toContain(COUNTER);
  });

  it("is empty when the build did not say", () => {
    expect(buildMigrations("")).toEqual([]);
    expect(buildMigrations("undefined,migration_lock.toml")).toEqual([]);
  });
});

describe("missingMigrations", () => {
  it("names the one that was missed on 1 January 2027", () => {
    expect(missingMigrations(folder, folder.filter((n) => n !== COUNTER))).toEqual([COUNTER]);
  });

  it("does not mind a database ahead of the build: the SQL is run before the push", () => {
    expect(missingMigrations([COUNTER], [COUNTER, INVENTED])).toEqual([]);
  });
});

// A spy on the Prisma client does not restore cleanly, so the real queries come first.
describe("loadMissingMigrations", () => {
  it("finds nothing missing in this database", async () => {
    expect(await loadMissingMigrations(0, folder)).toEqual([]);
  });

  it("finds one that is, says so again at once, and looks again after half a minute", async () => {
    expect(await loadMissingMigrations(0, [...folder, INVENTED])).toEqual([INVENTED]);
    expect(await loadMissingMigrations(29_000, folder)).toEqual([INVENTED]);
    expect(await loadMissingMigrations(30_000, folder)).toEqual([]);
    // Nothing missing: settled for this process.
    expect(await loadMissingMigrations(10 ** 9, [...folder, INVENTED])).toEqual([]);
  });

  it("writes the names to the server log at startup", async () => {
    vi.stubEnv("APP_MIGRATIONS", [...folder, INVENTED].join(","));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await logMissingMigrations();
    expect(log).toHaveBeenCalledWith(`[migrations] 1 not applied to this database: ${INVENTED}`);
  });

  it("is unknown, not an error, when the table cannot be read or the list is empty", async () => {
    expect(await loadMissingMigrations(0, [])).toBeNull();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(db, "$queryRaw").mockRejectedValue(new Error("no such table"));
    expect(await loadMissingMigrations(0, folder)).toBeNull();
  });
});

/**
 * GET /api/v1/technician-kpi and the Integrasi API actions, against the local
 * MariaDB (vitest.setup.ts refuses any other). Fixtures are namespaced per run
 * and removed in afterAll.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (fn: unknown) => fn }));

const session = { userId: "", role: "Administrator", name: "QC" };
vi.mock("@/lib/session", () => ({
  requireSession: async () => session,
  getSession: async () => session,
  requireRole: async (...roles: string[]) => {
    if (!roles.includes(session.role) && !(session.role === "Owner" && roles.includes("Administrator"))) throw new Error("Unauthorized");
    return session;
  },
}));

const { db } = await import("@/lib/db");
const { GET } = await import("./route");
const { resetApiRateLimits } = await import("@/lib/api-clients/auth");
const { generateApiToken, hashApiToken, tokenDisplayPrefix } = await import("@/lib/api-clients/token");
const { createApiClientAction, rotateApiClientAction, revokeApiClientAction } = await import("@/app/actions/api-clients");
const { loadTargetData } = await import("@/lib/reports/technicians-data");
const { summarizeTargets } = await import("@/lib/reports/technicians");
const { currentMonth } = await import("@/lib/reports/parts");

const RUN = `kpi${Date.now().toString(36)}`;
const clientIds: string[] = [];
let techId = "";
let adminId = "";

function call(query: string, token: string | null) {
  const headers = new Headers(token === null ? {} : { authorization: `Bearer ${token}` });
  return GET(new NextRequest(`http://local/api/v1/technician-kpi${query}`, { headers }));
}

async function client(name: string, scopes: string[], revoked = false) {
  const token = generateApiToken();
  const c = await db.apiClient.create({
    data: {
      name: `${RUN} ${name}`,
      token_hash: hashApiToken(token),
      token_prefix: tokenDisplayPrefix(token),
      scopes,
      created_by_name: "QC",
      revoked_at: revoked ? new Date() : null,
    },
    select: { id: true },
  });
  clientIds.push(c.id);
  return { id: c.id, token };
}

let hris: { id: string; token: string };
let other: { id: string; token: string };
let revoked: { id: string; token: string };

beforeAll(async () => {
  hris = await client("HRIS", ["hris.kpi"]);
  other = await client("Lain", []);
  revoked = await client("Dicabut", ["hris.kpi"], true);
  const tech = await db.user.create({
    data: { name: `${RUN} Teknisi`, email: `${RUN}.tek@qc.local`, phone_number: "-", address: "-", role: "Technician", password: "x", sso_sub: `${RUN}-sub` },
    select: { id: true },
  });
  techId = tech.id;
  const admin = await db.user.create({
    data: { name: `${RUN} Admin`, email: `${RUN}.adm@qc.local`, phone_number: "-", address: "-", role: "Administrator", password: "x" },
    select: { id: true },
  });
  adminId = admin.id;
  // A month nobody worked in, with a target for the fixture technician only.
  await db.technicianTarget.create({ data: { scope: techId, effective_month: "2020-01", jobs: 40, revenue: 5_000_000, points: null } });
});

afterAll(async () => {
  await db.technicianTarget.deleteMany({ where: { scope: techId } });
  await db.apiClient.deleteMany({ where: { OR: [{ id: { in: clientIds } }, { name: { startsWith: RUN } }] } });
  await db.user.deleteMany({ where: { id: { in: [techId, adminId] } } });
});

beforeEach(() => resetApiRateLimits());

describe("who may call", () => {
  it("401 without a token, with a wrong one, and with a revoked one", async () => {
    for (const token of [null, "hns_wrong", revoked.token]) {
      const res = await call("?month=2020-01", token);
      expect(res.status, String(token)).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = await res.text();
      expect(body).not.toContain("hns_");
    }
  });

  it("403 for a client without hris.kpi", async () => {
    expect((await call("?month=2020-01", other.token)).status).toBe(403);
  });

  it("400 for a bad or future month, or bad paging", async () => {
    const next = currentMonth(Date.now() + 40 * 86_400_000);
    for (const q of ["", "?month=2020-1", "?month=2020-13", `?month=${next}`, "?month=2020-01&page=0", "?month=2020-01&limit=x"]) {
      expect((await call(q, hris.token)).status, q).toBe(400);
    }
  });

  it("429 past 60 requests a minute, per client", async () => {
    for (let i = 0; i < 60; i++) expect((await call("?month=bad", hris.token)).status).toBe(400);
    const res = await call("?month=bad", hris.token);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("records last use at most once a minute", async () => {
    await db.apiClient.update({ where: { id: hris.id }, data: { last_used_at: null } });
    await call("?month=bad", hris.token);
    const first = (await db.apiClient.findUnique({ where: { id: hris.id }, select: { last_used_at: true } }))?.last_used_at;
    expect(first).toBeInstanceOf(Date);
    await call("?month=bad", hris.token);
    const second = (await db.apiClient.findUnique({ where: { id: hris.id }, select: { last_used_at: true } }))?.last_used_at;
    expect(second?.getTime()).toBe(first?.getTime());
  });
});

describe("what it answers", () => {
  it("lists a technician with no work at zero, with their target, matched by ssoSub and email", async () => {
    const res = await call("?month=2020-01&limit=200", hris.token);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.meta).toMatchObject({ month: "2020-01", final: true, page: 1, limit: 200, hasMore: false });
    const row = body.data.find((r: { user: { id: string } }) => r.user.id === techId);
    expect(row).toEqual({
      user: { id: techId, email: `${RUN}.tek@qc.local`, ssoSub: `${RUN}-sub` },
      actual: { jobs: 0, revenue: 0, points: 0 },
      target: { jobs: 40, revenue: 5_000_000, points: null },
      targetAsSet: { jobs: 40, revenue: 5_000_000, points: null },
      leaveDays: 0,
      notes: { untypedJobs: 0, unpricedLines: 0 },
    });
    const ids = body.data.map((r: { user: { id: string } }) => r.user.id);
    expect(ids).toEqual([...ids].sort());
    expect(JSON.stringify(body)).not.toContain(`${RUN} Teknisi`);
  });

  it("answers the current month as not final", async () => {
    const body = await (await call(`?month=${currentMonth(Date.now())}&limit=1`, hris.token)).json();
    expect(body.meta.final).toBe(false);
  });

  it("gives every technician the Target Teknisi report's own figures for the latest month with work", async () => {
    const latest = await db.ticketStatusLog.findFirst({ where: { new_status: "done" }, orderBy: { created_at: "desc" }, select: { created_at: true } });
    const month = currentMonth(latest?.created_at.getTime() ?? Date.now());
    const data = await loadTargetData(month, null);
    const report = summarizeTargets(data?.technicians ?? [], data?.doneTickets ?? [], data?.lines ?? []);

    const rows: { user: { id: string }; actual: { jobs: number; revenue: number; points: number } }[] = [];
    for (let page = 1; ; page++) {
      const body = await (await call(`?month=${month}&page=${page}&limit=5`, hris.token)).json();
      rows.push(...body.data);
      if (!body.meta.hasMore) break;
    }
    expect(rows.length).toBe(report.rows.length);
    for (const r of report.rows) {
      const api = rows.find((x) => x.user.id === r.technician.id);
      expect(api?.actual, r.technician.id).toEqual({ jobs: r.jobs, revenue: r.revenue, points: r.points });
    }
  });
});

describe("Integrasi API actions", () => {
  beforeEach(() => Object.assign(session, { userId: adminId, role: "Administrator" }));

  it("shows the token once, stores only its hash, and the token works", async () => {
    const fd = new FormData();
    fd.set("name", `${RUN} HRIS baru`);
    fd.append("scopes", "hris.kpi");
    const res = await createApiClientAction(fd);
    if (!("success" in res)) throw new Error(res.error);
    clientIds.push(res.id);
    const row = await db.apiClient.findUnique({ where: { id: res.id } });
    expect(row?.token_hash).toBe(hashApiToken(res.token));
    expect(JSON.stringify(row)).not.toContain(res.token);
    expect((await call("?month=2020-01&limit=1", res.token)).status).toBe(200);

    expect(await createApiClientAction(fd)).toEqual({ error: "Sudah ada client dengan nama itu." });
  });

  it("rotate stops the old token at once; revoke stops the new one", async () => {
    const c = await client("Putar", ["hris.kpi"]);
    const rotated = await rotateApiClientAction(c.id);
    if (!("success" in rotated)) throw new Error(rotated.error);
    expect((await call("?month=2020-01&limit=1", c.token)).status).toBe(401);
    expect((await call("?month=2020-01&limit=1", rotated.token)).status).toBe(200);

    expect(await revokeApiClientAction(c.id)).toEqual({ success: true });
    expect((await call("?month=2020-01&limit=1", rotated.token)).status).toBe(401);
    expect(await revokeApiClientAction(c.id)).toEqual({ error: "Client ini sudah dicabut." });
  });

  it("is refused to anyone but Owner and Administrator", async () => {
    Object.assign(session, { userId: techId, role: "Technician" });
    await expect(rotateApiClientAction(hris.id)).rejects.toThrow();
    await expect(revokeApiClientAction(hris.id)).rejects.toThrow();
    expect((await call("?month=2020-01&limit=1", hris.token)).status).toBe(200);
  });
});

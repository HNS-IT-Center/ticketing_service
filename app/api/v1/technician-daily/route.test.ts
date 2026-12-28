/**
 * GET /api/v1/technician-daily and changing a client's scopes, against the
 * local MariaDB (vitest.setup.ts refuses any other). Fixtures are namespaced
 * per run and removed in afterAll.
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
const { updateApiClientScopesAction } = await import("@/app/actions/api-clients");

const RUN = `dly${Date.now().toString(36)}`;
const clientIds: string[] = [];
const userIds: string[] = [];
let ticketId = "";
let techId = "";
let leftId = "";
let idleId = "";
let gonerId = "";
let adminId = "";

function call(query: string, token: string | null) {
  const headers = new Headers(token === null ? {} : { authorization: `Bearer ${token}` });
  return GET(new NextRequest(`http://local/api/v1/technician-daily${query}`, { headers }));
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

async function user(key: string, role: "Technician" | "Administrator", active = true) {
  const u = await db.user.create({
    data: {
      name: `${RUN} ${key}`,
      email: `${RUN}.${key}@qc.local`,
      phone_number: "-",
      address: "-",
      role,
      password: "x",
      is_active: active,
      sso_sub: key === "tek" ? `${RUN}-sub` : null,
    },
    select: { id: true },
  });
  userIds.push(u.id);
  return u.id;
}

let web: { id: string; token: string };
let hris: { id: string; token: string };
let revoked: { id: string; token: string };

// Two WIB days in a month nobody worked in: 23.50 on the 10th and after midnight on the 11th.
const day = (iso: string) => new Date(iso);

beforeAll(async () => {
  web = await client("Web Data", ["report.daily"]);
  hris = await client("HRIS", ["hris.kpi"]);
  revoked = await client("Dicabut", ["report.daily"], true);
  techId = await user("tek", "Technician");
  leftId = await user("keluar", "Technician", false);
  idleId = await user("kosong", "Technician");
  gonerId = await user("lama", "Technician", false);
  adminId = await user("adm", "Administrator");
  const ticket = await db.ticket.create({
    data: {
      ticket_code: `${RUN}-1`,
      ticket_type: "service",
      status: "completed",
      device_type: "Laptop_Office",
      device_name: "ASUS X441",
      technician_id: leftId, // moved since: the log decides, not this
      customer_name: `${RUN} Pelanggan Rahasia`,
      customer_phone: "081234567890",
      notes: "catatan rahasia",
      charges: {
        create: [
          { kind: "service_fee", description: "Instal ulang", quantity: 1, unit_price: 123_457, created_by_id: techId },
          { kind: "part", description: "RAM rahasia", quantity: 1, unit_price: 999, created_by_id: techId },
        ],
      },
    },
    select: { id: true },
  });
  ticketId = ticket.id;
  const status = (by: string, from: string | null, to: string, at: string, reason: string | null = null) => ({
    ticket_id: ticketId,
    old_status: from as never,
    new_status: to as never,
    reason,
    changed_by: by,
    created_at: day(at),
  });
  await db.ticketStatusLog.createMany({
    data: [
      status(techId, null, "waiting", "2020-01-10T01:00:00Z"),
      status(techId, "waiting", "on_progress", "2020-01-10T02:00:00Z"),
      status(techId, "on_progress", "on_progress", "2020-01-10T03:00:00Z", "tunggu Pak Rahasia"),
      status(techId, "on_progress", "on_progress", "2020-01-10T04:00:00Z"),
      status(techId, "on_progress", "on_progress", "2020-01-10T05:00:00Z", "Upload foto sebelum dirakit (First Build)"),
      status(leftId, "on_progress", "done", "2020-01-10T17:10:00Z"), // 00.10 WIB on the 11th
      status(adminId, "done", "on_progress", "2020-01-10T18:00:00Z"),
      status(techId, "done", "ready_for_pickup", "2020-01-10T19:00:00Z"),
    ],
  });
  await db.ticketTimeLog.createMany({
    data: [
      { ticket_id: ticketId, event: "START", created_at: day("2020-01-10T02:00:00Z") },
      { ticket_id: ticketId, event: "PAUSE", created_at: day("2020-01-10T03:00:00Z"), reason: "tunggu Pak Rahasia" },
      { ticket_id: ticketId, event: "RESUME", created_at: day("2020-01-10T04:00:00Z") },
      { ticket_id: ticketId, event: "DONE", created_at: day("2020-01-10T17:10:00Z") },
    ],
  });
});

afterAll(async () => {
  await db.ticketStatusLog.deleteMany({ where: { ticket_id: ticketId } });
  await db.ticketTimeLog.deleteMany({ where: { ticket_id: ticketId } });
  await db.ticketCharge.deleteMany({ where: { ticket_id: ticketId } });
  await db.ticket.deleteMany({ where: { id: ticketId } });
  await db.activityLog.deleteMany({ where: { entity_id: { in: clientIds } } });
  await db.apiClient.deleteMany({ where: { id: { in: clientIds } } });
  await db.user.deleteMany({ where: { id: { in: userIds } } });
});

beforeEach(() => {
  resetApiRateLimits();
  Object.assign(session, { userId: adminId, role: "Administrator" });
});

const RANGE = "?from=2020-01-10&to=2020-01-11&limit=200";

describe("who may call", () => {
  it("401 without a token, with a wrong one, and with a revoked one", async () => {
    for (const token of [null, "hns_wrong", revoked.token]) {
      const res = await call(RANGE, token);
      expect(res.status, String(token)).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("403 for a client with only hris.kpi", async () => {
    expect((await call(RANGE, hris.token)).status).toBe(403);
  });

  it("400 for a bad range or paging", async () => {
    for (const q of ["", "?from=2020-01-10", "?from=2020-01-11&to=2020-01-10", "?from=2020-01-01&to=2020-12-31", "?from=2020-01-10&to=2099-01-01", `${RANGE}&page=0`]) {
      expect((await call(q, web.token)).status, q).toBe(400);
    }
  });
});

describe("what it answers", () => {
  it("credits each action to who did it, on its WIB day", async () => {
    const res = await call(RANGE, web.token);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.meta).toMatchObject({ from: "2020-01-10", to: "2020-01-11", page: 1, hasMore: false });
    const row = (id: string) => body.data.find((r: { user: { id: string } }) => r.user.id === id);

    const ticket = { code: `${RUN}-1`, type: "service", unit: "ASUS X441", store: null, status: "completed", jobs: [{ name: "Instal ulang", qty: 1 }] };
    expect(row(techId)).toEqual({
      user: { id: techId, email: `${RUN}.tek@qc.local`, ssoSub: `${RUN}-sub` },
      days: [
        {
          date: "2020-01-10",
          tickets: [
            {
              ...ticket,
              events: [
                { kind: "start", at: "2020-01-10T02:00:00.000Z" },
                { kind: "pause", at: "2020-01-10T03:00:00.000Z" },
                { kind: "resume", at: "2020-01-10T04:00:00.000Z" },
              ],
            },
          ],
        },
      ],
    });
    // Deactivated since, but did work in the range.
    expect(row(leftId).days).toEqual([{ date: "2020-01-11", tickets: [{ ...ticket, events: [{ kind: "done", at: "2020-01-10T17:10:00.000Z" }] }] }]);
    expect(row(idleId).days).toEqual([]);
    expect(row(gonerId)).toBeUndefined();
    expect(row(adminId)).toBeUndefined();
  });

  it("carries no names, customers, typed reasons or prices", async () => {
    const text = await (await call(RANGE, web.token)).text();
    for (const secret of ["Rahasia", "rahasia", "081234567890", "123457", `${RUN} tek`, "Upload foto"]) {
      expect(text, secret).not.toContain(secret);
    }
  });
});

describe("changing a client's scopes", () => {
  const form = (...scopes: string[]) => {
    const fd = new FormData();
    for (const s of scopes) fd.append("scopes", s);
    return fd;
  };

  it("adds a scope without touching the token", async () => {
    const c = await client("Ubah", ["hris.kpi"]);
    expect((await call(RANGE, c.token)).status).toBe(403);
    expect(await updateApiClientScopesAction(c.id, form("hris.kpi", "report.daily", "unknown"))).toEqual({ success: true });
    expect((await call(RANGE, c.token)).status).toBe(200);
    const row = await db.apiClient.findUnique({ where: { id: c.id }, select: { scopes: true, rotated_at: true } });
    expect(row).toEqual({ scopes: ["hris.kpi", "report.daily"], rotated_at: null });
    expect(await updateApiClientScopesAction(c.id, form("hris.kpi"))).toEqual({ success: true });
    expect((await call(RANGE, c.token)).status).toBe(403);
  });

  it("refuses no scope, a revoked or unknown client, and other roles", async () => {
    expect(await updateApiClientScopesAction(web.id, form("unknown"))).toEqual({ error: "Pilih minimal satu izin." });
    expect(await updateApiClientScopesAction(revoked.id, form("hris.kpi"))).toHaveProperty("error");
    expect(await updateApiClientScopesAction("tidak-ada", form("hris.kpi"))).toEqual({ error: "Client tidak ditemukan." });
    Object.assign(session, { userId: techId, role: "Technician" });
    await expect(updateApiClientScopesAction(web.id, form("hris.kpi"))).rejects.toThrow();
  });
});

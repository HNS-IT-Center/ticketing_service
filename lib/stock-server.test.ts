/**
 * Rakitan PC lists every build ticket: Rakit PC, and an Upgrade on a Rakitan
 * PC (isBuildTicket), the latter marked. Runs against the local database;
 * every row it makes starts with RUN and is removed in afterAll.
 */
import { describe, it, expect, afterAll, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { db } = await import("@/lib/db");
const { loadBuilds } = await import("./stock-server");

const RUN = `stocktest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

async function makeTicket(type: "pc_build" | "upgrade" | "service", device: "PC_Gaming" | "PC_Office" | "Laptop_Office") {
  return db.ticket.create({
    data: {
      ticket_code: `${RUN}_${type}_${device}`,
      ticket_type: type,
      device_type: device,
      status: "waiting",
      pickup_method: "self_pickup",
    },
    select: { id: true, ticket_code: true },
  });
}

afterAll(async () => {
  await db.ticket.deleteMany({ where: { ticket_code: { startsWith: RUN } } });
});

describe("loadBuilds", () => {
  it("lists Rakit PC and Upgrade Rakitan PC, marking the upgrade, and leaves other tickets out", async () => {
    const build = await makeTicket("pc_build", "PC_Gaming");
    const upgradePc = await makeTicket("upgrade", "PC_Office");
    const upgradeLaptop = await makeTicket("upgrade", "Laptop_Office");
    const service = await makeTicket("service", "PC_Gaming");

    const rows = (await loadBuilds(undefined, Date.now())).filter((r) => r.code.startsWith(RUN));
    const byId = new Map(rows.map((r) => [r.ticketId, r]));

    expect(byId.get(build.id)?.upgrade).toBe(false);
    expect(byId.get(upgradePc.id)?.upgrade).toBe(true);
    expect(byId.has(upgradeLaptop.id)).toBe(false);
    expect(byId.has(service.id)).toBe(false);
  });
});

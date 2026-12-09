import { describe, expect, it } from "vitest";
import {
  MISSING_CUSTOMER_NAME,
  directClaimMissing,
  parseDirectClaim,
  parseDirectClaimUpdate,
  readDirectClaimDates,
  wibYymm,
  type DirectClaimState,
} from "./direct-claim";

// 2026-12-09 10:00 WIB
const NOW = Date.parse("2026-12-09T03:00:00Z");
const wib = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - 7 * 3600_000);

describe("parseDirectClaim", () => {
  const base = { stage: "in_vendor_process", unit_ownership: "store_stock", device_name: "MONITOR GIGABYTE GS27FA" };

  it("needs only the stage, the ownership and the unit", () => {
    const r = parseDirectClaim(base, { now: NOW, mayBackdate: true });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.deviceType).toBe("Other_Device");
    expect(r.value.deviceSn).toBeNull();
    expect(r.value.stockTransferNumber).toBeNull();
    expect(r.value.dates.claimAt.getTime()).toBe(NOW);
  });

  it("refuses an unknown stage and a missing ownership", () => {
    expect(parseDirectClaim({ ...base, stage: "closed" }, { now: NOW, mayBackdate: true }).ok).toBe(false);
    expect(parseDirectClaim({ ...base, unit_ownership: "" }, { now: NOW, mayBackdate: true }).ok).toBe(false);
  });

  it("asks for the vendor's decision only at Keputusan Keluar", () => {
    const decided = { ...base, stage: "vendor_decided" };
    expect(parseDirectClaim(decided, { now: NOW, mayBackdate: true })).toMatchObject({ ok: false });
    const r = parseDirectClaim({ ...decided, decision: "replaced", replacement_sn: "SN-NEW" }, { now: NOW, mayBackdate: true });
    expect(r.ok && r.value.decision).toBe("replaced");
    expect(r.ok && r.value.replacementSn).toBe("SN-NEW");
  });

  it("holds with 'Lainnya' when no category is picked", () => {
    const r = parseDirectClaim({ ...base, stage: "on_hold", hold_reason: "Eskalasi purchasing" }, { now: NOW, mayBackdate: true });
    expect(r.ok && r.value.holdReasonCode).toBe("other");
    expect(r.ok && r.value.holdReason).toBe("Eskalasi purchasing");
  });

  it("drops customer data on store stock, and stock data on a customer's unit", () => {
    const store = parseDirectClaim({ ...base, customer_name: "Budi", stock_origin: "NGH" }, { now: NOW, mayBackdate: true });
    expect(store.ok && store.value.customerName).toBeNull();
    expect(store.ok && store.value.stockOrigin).toBe("NGH");
    const user = parseDirectClaim(
      { ...base, unit_ownership: "customer", customer_phone: "0812 3456 789", stock_origin: "NGH" },
      { now: NOW, mayBackdate: true },
    );
    expect(user.ok && user.value.customerPhone).toBe("+628123456789");
    expect(user.ok && user.value.stockOrigin).toBeNull();
  });

  it("keeps vendor numbers only for a unit at a vendor", () => {
    const r = parseDirectClaim({ ...base, stage: "verified", vendor_rma_number: "VCL.1", shipping_tracking: "JNE1" }, { now: NOW, mayBackdate: true });
    expect(r.ok && r.value.vendorRmaNumber).toBeNull();
    expect(r.ok && r.value.shippingTracking).toBeNull();
  });
});

describe("readDirectClaimDates", () => {
  it("records everything as now without the back-dating permission, whatever was typed", () => {
    const r = readDirectClaimDates({ claim_date: "2026-06-19", submitted_date: "2026-07-06" }, "in_vendor_process", {
      now: NOW,
      mayBackdate: false,
    });
    expect(r.ok && r.value.claimAt.getTime()).toBe(NOW);
    expect(r.ok && r.value.submittedAt?.getTime()).toBe(NOW);
    expect(r.ok && r.value.decidedAt).toBeNull();
  });

  it("keeps the old dates as WIB midnights, and the stage starts at the latest", () => {
    const r = readDirectClaimDates({ claim_date: "2026-06-19", submitted_date: "2026-07-06" }, "in_vendor_process", {
      now: NOW,
      mayBackdate: true,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.claimAt).toEqual(wib("2026-06-19"));
    expect(r.value.submittedAt).toEqual(wib("2026-07-06"));
    expect(r.value.stageAt).toEqual(wib("2026-07-06"));
  });

  it("leaves an unknown sending date empty instead of inventing one", () => {
    const r = readDirectClaimDates({ claim_date: "2026-05-11" }, "submitted_to_vendor", { now: NOW, mayBackdate: true });
    expect(r.ok && r.value.submittedAt).toBeNull();
    expect(r.ok && r.value.stageAt).toEqual(wib("2026-05-11"));
  });

  it("stamps today as now, not midnight", () => {
    const r = readDirectClaimDates({ claim_date: "2026-12-09" }, "verified", { now: NOW, mayBackdate: true });
    expect(r.ok && r.value.claimAt.getTime()).toBe(NOW);
  });

  it("refuses the future, typos far in the past, and dates out of order", () => {
    const opts = { now: NOW, mayBackdate: true };
    expect(readDirectClaimDates({ claim_date: "2026-12-10" }, "verified", opts).ok).toBe(false);
    expect(readDirectClaimDates({ claim_date: "2020-01-01" }, "verified", opts).ok).toBe(false);
    expect(readDirectClaimDates({ claim_date: "2026-13-01" }, "verified", opts).ok).toBe(false);
    expect(readDirectClaimDates({ claim_date: "2026-07-10", submitted_date: "2026-07-06" }, "in_vendor_process", opts).ok).toBe(false);
    expect(
      readDirectClaimDates({ claim_date: "2026-07-01", submitted_date: "2026-07-06", decided_date: "2026-07-05" }, "vendor_decided", opts).ok,
    ).toBe(false);
  });

  it("ignores vendor dates at a stage before the vendor", () => {
    const r = readDirectClaimDates({ claim_date: "2026-07-01", submitted_date: "2026-07-06" }, "verified", { now: NOW, mayBackdate: true });
    expect(r.ok && r.value.submittedAt).toBeNull();
  });
});

describe("wibYymm", () => {
  it("is the month in Batam, not UTC", () => {
    expect(wibYymm(new Date("2026-06-30T18:00:00Z"))).toBe("2607");
    expect(wibYymm(new Date("2026-06-30T16:00:00Z"))).toBe("2606");
  });
});

describe("directClaimMissing", () => {
  const state = (over: Partial<DirectClaimState> = {}, ticket: Partial<DirectClaimState["ticket"]> = {}): DirectClaimState => ({
    status: "in_vendor_process",
    unit_ownership: "store_stock",
    stock_origin: "NGH",
    stock_transfer_number: "IT.2026.09.00792",
    vendor_name: "AGRES JAKARTA",
    vendor_rma_number: "VCL.2026.01.00004",
    submitted_at: new Date(),
    decided_at: null,
    decision: null,
    ...over,
    ticket: { customer_name: null, customer_phone: null, device_sn: "SN1", device_sku: "2511000176", ...ticket },
  });

  it("is empty when nothing is missing", () => {
    expect(directClaimMissing(state())).toEqual([]);
  });

  it("lists store-stock and vendor gaps", () => {
    expect(directClaimMissing(state({ stock_transfer_number: null, vendor_name: null, vendor_rma_number: "", submitted_at: null }, { device_sku: null }))).toEqual([
      "Kode barang Accurate",
      "Nomor pemindahan stok",
      "Vendor",
      "Nomor klaim pemasok",
      "Tanggal kirim ke vendor",
    ]);
  });

  it("asks for a customer's name and phone, never for store stock", () => {
    const user = state({ unit_ownership: "customer", stock_origin: null, stock_transfer_number: null }, { customer_name: MISSING_CUSTOMER_NAME });
    expect(directClaimMissing(user)).toEqual(["Nama customer", "Nomor HP customer"]);
  });

  it("does not ask for vendor data before the unit went out", () => {
    expect(directClaimMissing(state({ status: "verified", vendor_name: null, submitted_at: null }))).toEqual([]);
  });
});

describe("parseDirectClaimUpdate", () => {
  const ctx = {
    now: NOW,
    mayBackdate: true,
    ownership: "customer" as const,
    status: "in_vendor_process" as const,
    hasDecision: false,
    claimAt: wib("2026-06-19"),
    submittedAt: null,
  };

  it("sets what was sent, clears what was sent empty, leaves the rest", () => {
    const r = parseDirectClaimUpdate({ customer_name: "Rina", customer_phone: "", shipping_tracking: "JNE1" }, ctx);
    expect(r.ok && r.value).toEqual({ ticket: { customer_name: "Rina", customer_phone: null }, rmaCase: { shipping_tracking: "JNE1" } });
  });

  it("puts the placeholder back when a customer's name is cleared", () => {
    const r = parseDirectClaimUpdate({ customer_name: "  " }, ctx);
    expect(r.ok && r.value.ticket.customer_name).toBe(MISSING_CUSTOMER_NAME);
  });

  it("ignores fields of the other ownership", () => {
    const r = parseDirectClaimUpdate({ stock_transfer_number: "IT.1", vendor_rma_number: "VCL.1" }, ctx);
    expect(r.ok && r.value.rmaCase).toEqual({});
  });

  it("sets dates only with the permission, and checks their order against what is stored", () => {
    expect(parseDirectClaimUpdate({ submitted_date: "2026-07-06" }, { ...ctx, mayBackdate: false })).toMatchObject({
      ok: true,
      value: { rmaCase: {} },
    });
    const r = parseDirectClaimUpdate({ submitted_date: "2026-07-06" }, ctx);
    expect(r.ok && r.value.rmaCase.submitted_at).toEqual(wib("2026-07-06"));
    expect(parseDirectClaimUpdate({ submitted_date: "2026-06-01" }, ctx).ok).toBe(false);
  });
});

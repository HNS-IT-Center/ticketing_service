import { describe, expect, it } from "vitest";
import { codeYear, formatTicketCode, ticketCodeSortKey, ticketTypeCode, usesNewCode } from "./ticket-number";

describe("ticket number", () => {
  it("switches at midnight WIB, 1 January 2027", () => {
    expect(usesNewCode(new Date("2026-12-31T16:59:59Z"))).toBe(false);
    expect(usesNewCode(new Date("2026-12-31T17:00:00Z"))).toBe(true);
  });

  it("gives each kind of work its fixed digits", () => {
    expect((["pc_build", "service", "warranty_claim", "cleaning", "upgrade"] as const).map(ticketTypeCode)).toEqual(["01", "02", "03", "04", "05"]);
  });

  it("dates the code and its year in WIB", () => {
    const at = new Date("2027-12-31T17:30:00Z"); // 00:30 on 1 January in Batam
    expect(formatTicketCode("NGH", "service", at, 1)).toBe("NGH-02-010128-0001");
    expect(codeYear(at)).toBe(2028);
  });

  it("grows past 9999 instead of wrapping", () => {
    expect(formatTicketCode("NGW", "pc_build", new Date("2027-11-05T03:00:00Z"), 10_000)).toBe("NGW-01-051127-10000");
  });

  it("sorts old codes first, then by day and number whatever the kind", () => {
    const sorted = ["NGH-01-010227-0146", "NGH-000457", "NGH-05-030128-0001", "NGH-02-310127-0145", "NGH-000099", "NGH-01-010227-10000"].sort((a, b) =>
      ticketCodeSortKey(a) < ticketCodeSortKey(b) ? -1 : 1,
    );
    expect(sorted).toEqual(["NGH-000099", "NGH-000457", "NGH-02-310127-0145", "NGH-01-010227-0146", "NGH-01-010227-10000", "NGH-05-030128-0001"]);
  });
});

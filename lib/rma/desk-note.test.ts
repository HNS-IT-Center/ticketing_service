import { describe, expect, it } from "vitest";
import { DESK_NOTE_MAX, mayEditDeskNote, validateDeskNote } from "./desk-note";

describe("desk note", () => {
  it("is for RMA, Administrator and Owner only", () => {
    expect(mayEditDeskNote("RMA")).toBe(true);
    expect(mayEditDeskNote("Administrator")).toBe(true);
    expect(mayEditDeskNote("Owner")).toBe(true);
    for (const r of ["Technician", "Sales", "StoreSupervisor", "StockAdmin", "Finance"]) {
      expect(mayEditDeskNote(r)).toBe(false);
      expect(validateDeskNote(r, "x")).toMatchObject({ ok: false });
    }
  });

  it("trims, keeps line breaks, clears on empty", () => {
    expect(validateDeskNote("RMA", "  baut kurang\r\nsedang dicari  ")).toEqual({ ok: true, note: "baut kurang\nsedang dicari" });
    expect(validateDeskNote("RMA", "   ")).toEqual({ ok: true, note: null });
    expect(validateDeskNote("RMA", null)).toEqual({ ok: true, note: null });
  });

  it("refuses an over-long note", () => {
    expect(validateDeskNote("RMA", "a".repeat(DESK_NOTE_MAX))).toMatchObject({ ok: true });
    expect(validateDeskNote("RMA", "a".repeat(DESK_NOTE_MAX + 1))).toMatchObject({ ok: false });
  });
});

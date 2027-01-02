import { describe, expect, it } from "vitest";
import { proofsOf } from "@/components/tickets/proof";

const attachment = (id: string, name: string) => ({
  id,
  file_url: `https://r2.test/tickets/t1/${name}`,
  file_type: "image",
  created_at: new Date("2026-12-30T02:00:00Z"),
});

const PAYMENT = "https://r2.test/tickets/t1/payment_proof-1798855200000-ab12cd.jpg";
const HANDOVER = "https://r2.test/tickets/t1/progress_proof-1798858800000-ef34gh.jpg";
const none = { attachments: [], payment_proof_url: null, progress_proof_url: null };

describe("proofsOf", () => {
  it("adds the admin's handover photos after the technician's proofs", () => {
    const work = attachment("a1", "work-proof_NGW-1_foto.jpg");
    const proofs = proofsOf({
      attachments: [attachment("a0", "foto-unit.jpg"), work],
      payment_proof_url: PAYMENT,
      progress_proof_url: HANDOVER,
    });
    expect(proofs).toEqual([
      work,
      { id: "payment-proof", file_url: PAYMENT, file_type: "image", created_at: new Date(1798855200000), proof: "payment-proof" },
      { id: "pickup-proof", file_url: HANDOVER, file_type: "image", created_at: new Date(1798858800000), proof: "pickup-proof" },
    ]);
  });

  it("shows nothing on a ticket without proofs", () => {
    expect(proofsOf({ ...none, attachments: [attachment("a0", "foto-unit.jpg")] })).toEqual([]);
  });

  // The kind comes from the column, so an old or renamed file still gets its label.
  it("labels a photo by its column, and gives no time when the name has none", () => {
    expect(proofsOf({ ...none, payment_proof_url: "https://r2.test/lama/struk.jpg" })).toMatchObject([
      { proof: "payment-proof", created_at: undefined },
    ]);
  });
});

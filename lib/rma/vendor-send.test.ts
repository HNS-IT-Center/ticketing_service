import { describe, expect, it } from "vitest";
import {
  defaultMessageKind,
  formatWhatsapp,
  isVendorEvidence,
  isVendorEvidencePath,
  mailtoHref,
  numberedEvidence,
  offersVendorSend,
  vendorClaimMessage,
  vendorClaimSubject,
  vendorContactChannels,
  whatsappHref,
  type VendorMessageInput,
} from "./vendor-send";

describe("vendorContactChannels", () => {
  it("reads the numbers on the vendor list as WhatsApp", () => {
    expect(vendorContactChannels("6281927006000")).toEqual({ whatsapp: "6281927006000", email: null });
    expect(vendorContactChannels("0812-3431-4372")).toEqual({ whatsapp: "6281234314372", email: null });
    expect(vendorContactChannels("+62 813 1555 2388")).toEqual({ whatsapp: "6281315552388", email: null });
  });

  it("refuses numbers that would open a chat with nobody", () => {
    expect(vendorContactChannels("62874482").whatsapp).toBeNull(); // cut short
    expect(vendorContactChannels("628542591").whatsapp).toBeNull();
    expect(vendorContactChannels("18030161224").whatsapp).toBeNull(); // a hotline
    expect(vendorContactChannels("").whatsapp).toBeNull();
    expect(vendorContactChannels(null)).toEqual({ whatsapp: null, email: null });
  });

  it("finds an e-mail address, alone or beside a number", () => {
    expect(vendorContactChannels("Admin.Rizal@metrodata.co.id")).toEqual({ whatsapp: null, email: "Admin.Rizal@metrodata.co.id" });
    expect(vendorContactChannels("claim@vendor.id / 081927006000")).toEqual({
      whatsapp: "6281927006000",
      email: "claim@vendor.id",
    });
  });

  it("formats the number for the screen", () => {
    expect(formatWhatsapp("6281927006000")).toBe("+62 819-2700-6000");
  });
});

describe("isVendorEvidence", () => {
  const at = (name: string, file_type: "image" | "video" | "pdf" = "image", kind: "invoice" | "unit_photo" | null = null) => ({
    file_url: `https://files.example/tickets/abc/${name}`,
    file_type,
    kind,
  });

  it("sends the technician's photos and videos", () => {
    expect(isVendorEvidence(at("rma-damage_NGH-000153_1.jpg"))).toBe(true);
    expect(isVendorEvidence(at("rma-damage_NGH-000153_2.webm", "video"))).toBe(true);
    expect(isVendorEvidence(at("rma-hold-evidence_RMA-NGH-2611-0001_1730000000_1.mp4", "video"))).toBe(true);
    expect(isVendorEvidence(at("unit_1.jpg", "image", "unit_photo"))).toBe(true);
  });

  it("never sends an invoice, a receipt, the desk's refusal photos or a document", () => {
    expect(isVendorEvidence(at("rma-invoice_NGH-000153_nota.jpg"))).toBe(false);
    expect(isVendorEvidence(at("nota.jpg", "image", "invoice"))).toBe(false);
    expect(isVendorEvidence(at("rma-receipt_RMA-NGH-2611-0001_1.jpg"))).toBe(false);
    expect(isVendorEvidence(at("rma-ineligible_RMA-NGH-2611-0001_1.jpg"))).toBe(false);
    expect(isVendorEvidence(at("rma-damage_NGH-000153_1.pdf", "pdf"))).toBe(false);
    expect(isVendorEvidence(at("photo_1.jpg"))).toBe(false);
  });

  it("numbers the labels per kind", () => {
    const items = numberedEvidence([
      at("rma-damage_X_1.jpg"),
      at("rma-damage_X_2.mp4", "video"),
      at("rma-damage_X_3.jpg"),
      at("u.jpg", "image", "unit_photo"),
    ]);
    expect(items.map((i) => i.label)).toEqual([
      "Foto pengecekan teknisi 1",
      "Video pengecekan teknisi 1",
      "Foto pengecekan teknisi 2",
      "Foto unit saat diterima 1",
    ]);
  });
});

describe("isVendorEvidencePath", () => {
  it("opens the evidence page and its downloads only", () => {
    expect(isVendorEvidencePath("/v/Ab3dEf6hIj9k")).toBe(true);
    expect(isVendorEvidencePath("/v/Ab3dEf6hIj9k/unduh/cmabc123")).toBe(true);
    expect(isVendorEvidencePath("/v/short")).toBe(false);
    expect(isVendorEvidencePath("/v/Ab3dEf6hIj9k/other")).toBe(false);
    expect(isVendorEvidencePath("/rma/cases/x")).toBe(false);
  });
});

describe("the message", () => {
  const input: VendorMessageInput = {
    vendorName: "GMS",
    rmaCode: "RMA-NGH-2612-0004",
    storeName: "Nagoya Hill",
    deviceName: "NB VIVOBOOK 14 A1400KA",
    deviceBrand: "ASUS",
    deviceSn: "N8NRCX12345678",
    purchaseDate: new Date("2026-08-14T00:00:00Z"),
    faultDescription: "Layar berkedip lalu mati",
    testResult: "Tes monitor eksternal normal",
    physicalCondition: "Mulus",
    supplierClaimNumber: null,
    submittedAt: new Date("2026-12-01T03:00:00Z"),
    evidenceUrl: "https://ticketing.example/v/Ab3dEf6hIj9k",
    evidenceCount: 3,
    senderName: "Rina",
  };

  it("submits a claim with the unit, the findings and the evidence link", () => {
    const text = vendorClaimMessage("submit", input);
    expect(text).toContain("Halo GMS,");
    expect(text).toContain("No. RMA: RMA-NGH-2612-0004");
    expect(text).toContain("Unit: ASUS NB VIVOBOOK 14 A1400KA");
    expect(text).toContain("Serial Number: N8NRCX12345678");
    expect(text).toContain("Tanggal Pembelian: 14 Agustus 2026");
    expect(text).toContain("Hasil pengecekan teknisi:\nTes monitor eksternal normal");
    expect(text).toContain("Foto & video bukti pengecekan (3 file):\nhttps://ticketing.example/v/Ab3dEf6hIj9k");
    expect(text).toContain("Tim RMA HNS IT Center – Nagoya Hill");
    expect(text).not.toContain("No. Klaim");
  });

  it("asks after a claim with the vendor's own number", () => {
    const text = vendorClaimMessage("follow_up", { ...input, supplierClaimNumber: "GMS-7781" });
    expect(text).toContain("menanyakan perkembangan");
    expect(text).toContain("No. Klaim: GMS-7781");
    expect(text).toContain("Diajukan: 1 Desember 2026");
    expect(text).not.toContain("Keluhan");
  });

  it("leaves out what is not recorded, and does not repeat the brand", () => {
    const text = vendorClaimMessage("submit", {
      ...input,
      deviceName: "ASUS ROG G15",
      purchaseDate: null,
      physicalCondition: " ",
      evidenceUrl: null,
    });
    expect(text).toContain("Unit: ASUS ROG G15");
    expect(text).not.toContain("Tanggal Pembelian");
    expect(text).not.toContain("Kondisi fisik");
    expect(text).not.toContain("Foto & video");
  });

  it("titles the e-mail", () => {
    expect(vendorClaimSubject("submit", input)).toBe(
      "Pengajuan Klaim Garansi – RMA-NGH-2612-0004 – ASUS NB VIVOBOOK 14 A1400KA – SN N8NRCX12345678",
    );
  });

  it("builds the links", () => {
    expect(whatsappHref("6281927006000", "Halo & salam")).toBe("https://wa.me/6281927006000?text=Halo%20%26%20salam");
    expect(whatsappHref(null, "x")).toBe("https://wa.me/?text=x");
    expect(mailtoHref("a@b.id", "S 1", "L1\nL2")).toBe("mailto:a@b.id?subject=S%201&body=L1%0AL2");
  });

  it("is offered while the case is with the vendor", () => {
    expect(offersVendorSend("submitted_to_vendor")).toBe(true);
    expect(offersVendorSend("in_vendor_process")).toBe(true);
    expect(offersVendorSend("vendor_decided")).toBe(true);
    expect(offersVendorSend("verified")).toBe(false);
    expect(offersVendorSend("closed")).toBe(false);
    expect(defaultMessageKind("submitted_to_vendor")).toBe("submit");
    expect(defaultMessageKind("in_vendor_process")).toBe("follow_up");
  });
});

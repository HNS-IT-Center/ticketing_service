import { describe, expect, it } from "vitest";
import { BUILD_PHOTO_GUIDE, deviceTypeText, intakePhotoGuide, isBuildTicket, mayCreateUpgrade, minBuildPhotos, needsQuotation } from "./build-ticket";
import { attachmentLabelOf } from "@/components/tickets/proof";
import { signedAfter } from "@/lib/session-token";

describe("isBuildTicket", () => {
  it("is a Rakit PC ticket, or an Upgrade on a Rakitan PC", () => {
    expect(isBuildTicket("pc_build", "PC_Office")).toBe(true);
    expect(isBuildTicket("upgrade", "PC_Office")).toBe(true);
    expect(isBuildTicket("upgrade", "PC_Gaming")).toBe(true);
  });
  it("is not a laptop upgrade, an 'other' upgrade, nor any other type", () => {
    expect(isBuildTicket("upgrade", "Laptop_Office")).toBe(false);
    expect(isBuildTicket("upgrade", "Other_Device")).toBe(false);
    expect(isBuildTicket("service", "PC_Office")).toBe(false);
    expect(isBuildTicket("cleaning", "PC_Gaming")).toBe(false);
  });
});

describe("needsQuotation", () => {
  it("is every Rakit PC, and an Upgrade on a Rakitan PC of two items or more", () => {
    expect(needsQuotation("pc_build", "PC_Office", 0)).toBe(true);
    expect(needsQuotation("upgrade", "PC_Office", 1)).toBe(false);
    expect(needsQuotation("upgrade", "PC_Gaming", 2)).toBe(true);
    expect(needsQuotation("upgrade", "Laptop_Office", 3)).toBe(false);
    expect(needsQuotation("service", "PC_Office", 5)).toBe(false);
  });
});

describe("minBuildPhotos", () => {
  it("asks three photos of a build, one of a one-item Upgrade", () => {
    expect(minBuildPhotos("pc_build", "PC_Office", 0)).toBe(3);
    expect(minBuildPhotos("upgrade", "PC_Office", 2)).toBe(3);
    expect(minBuildPhotos("upgrade", "PC_Office", 1)).toBe(1);
  });
});

describe("intakePhotoGuide", () => {
  it("tells a one-item Upgrade one photo, any other build three, and nothing else anything", () => {
    expect(intakePhotoGuide("upgrade", "PC_Gaming", 1)).toBe(BUILD_PHOTO_GUIDE.intakeSingleUpgrade);
    expect(intakePhotoGuide("upgrade", "PC_Gaming", 2)).toBe(BUILD_PHOTO_GUIDE.intake);
    expect(intakePhotoGuide("pc_build", "PC_Office", 0)).toBe(BUILD_PHOTO_GUIDE.intake);
    expect(intakePhotoGuide("upgrade", "Laptop_Office", 1)).toBeNull();
    expect(intakePhotoGuide("service", "PC_Gaming", 0)).toBeNull();
  });
});

describe("mayCreateUpgrade", () => {
  it("lets technicians and admins open an Upgrade, not Sales nor RMA", () => {
    for (const r of ["Technician", "Administrator", "Owner"]) expect(mayCreateUpgrade(r)).toBe(true);
    for (const r of ["Sales", "RMA"]) expect(mayCreateUpgrade(r)).toBe(false);
  });
});

describe("deviceTypeText", () => {
  it("shows the typed kind when there is one", () => {
    expect(deviceTypeText("Other_Device", " PC AIO ")).toBe("PC AIO");
    expect(deviceTypeText("PC_Office", null)).toBe("PC Office");
  });
});

describe("attachmentLabelOf", () => {
  const R2 = "https://files.example/tickets/t1/";
  it("labels by kind first, then by the stored name", () => {
    expect(attachmentLabelOf({ file_url: R2 + "a.jpg", kind: "build_photo" })).toBe("Foto Komponen");
    expect(attachmentLabelOf({ file_url: R2 + "q.pdf", kind: "quotation" })).toBe("Quotation");
    expect(attachmentLabelOf({ file_url: R2 + "first-build_NGW-1_a.webp", kind: null })).toBe("Sebelum Dirakit");
    expect(attachmentLabelOf({ file_url: R2 + "revision-2_NGW-1_a.jpg", kind: null })).toBe("Revisi Rakitan");
    expect(attachmentLabelOf({ file_url: R2 + "foto.jpg", kind: null })).toBeNull();
  });
});

describe("signedAfter", () => {
  const cutoff = new Date("2026-12-17T03:00:00.500Z");
  it("refuses a cookie signed before everyone was signed out, or one that cannot say", () => {
    expect(signedAfter(Date.parse("2026-12-17T02:59:59Z") / 1000, cutoff)).toBe(false);
    expect(signedAfter(undefined, cutoff)).toBe(false);
  });
  it("keeps one signed in the same second or later", () => {
    expect(signedAfter(Date.parse("2026-12-17T03:00:00Z") / 1000, cutoff)).toBe(true);
    expect(signedAfter(Date.parse("2026-12-17T08:00:00Z") / 1000, cutoff)).toBe(true);
  });
});

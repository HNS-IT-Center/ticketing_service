import { describe, expect, it } from "vitest";
import { parseAnnouncementBody } from "./body";

describe("parseAnnouncementBody", () => {
  it("reads headings, bullets grouped into one list, and paragraphs", () => {
    const body = "Intro\n## Tiket Upgrade\n- satu\n- dua\n\n## Foto\n- tiga\nPenutup";
    expect(parseAnnouncementBody(body)).toEqual([
      { kind: "paragraph", text: "Intro" },
      { kind: "heading", text: "Tiket Upgrade" },
      { kind: "list", items: ["satu", "dua"] },
      { kind: "heading", text: "Foto" },
      { kind: "list", items: ["tiga"] },
      { kind: "paragraph", text: "Penutup" },
    ]);
  });

  it("accepts Windows line endings and skips blank lines", () => {
    expect(parseAnnouncementBody("a\r\n\r\n- b\r\n")).toEqual([
      { kind: "paragraph", text: "a" },
      { kind: "list", items: ["b"] },
    ]);
  });
});

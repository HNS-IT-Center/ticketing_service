import { describe, expect, it } from "vitest";
import { bearerToken, readApiClientForm, readScopes } from "./scopes";
import { generateApiToken, hashApiToken, tokenDisplayPrefix } from "./token";

describe("API tokens", () => {
  it("are random, prefixed, and hashed to 64 hex characters", () => {
    const a = generateApiToken();
    const b = generateApiToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^hns_[A-Za-z0-9_-]{43}$/);
    expect(hashApiToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashApiToken(a)).toBe(hashApiToken(a));
    expect(hashApiToken(a)).not.toContain(a.slice(4, 12));
  });

  it("keep only a short prefix for display", () => {
    expect(tokenDisplayPrefix("hns_abcdefghijk")).toBe("hns_abcdef");
  });

  it("are read from a Bearer header only", () => {
    expect(bearerToken("Bearer hns_x")).toBe("hns_x");
    expect(bearerToken("bearer   hns_x ")).toBe("hns_x");
    expect(bearerToken("Basic abc")).toBeNull();
    expect(bearerToken("Bearer")).toBeNull();
    expect(bearerToken("Bearer a b")).toBeNull();
    expect(bearerToken(null)).toBeNull();
    expect(bearerToken(`Bearer ${"x".repeat(300)}`)).toBeNull();
  });

  it("trust no scope they do not know", () => {
    expect(readScopes(["hris.kpi", "admin.all"])).toEqual(["hris.kpi"]);
    expect(readScopes("hris.kpi")).toEqual([]);
    expect(readScopes(null)).toEqual([]);
  });

  it("need a name and at least one known scope to make a client", () => {
    expect(readApiClientForm("  HRIS   HNS ", ["hris.kpi"])).toEqual({ ok: true, name: "HRIS HNS", scopes: ["hris.kpi"] });
    expect(readApiClientForm("", ["hris.kpi"])).toMatchObject({ ok: false });
    expect(readApiClientForm("HRIS", [])).toMatchObject({ ok: false });
    expect(readApiClientForm("HRIS", ["admin.all"])).toMatchObject({ ok: false });
    expect(readApiClientForm("x".repeat(81), ["hris.kpi"])).toMatchObject({ ok: false });
  });
});

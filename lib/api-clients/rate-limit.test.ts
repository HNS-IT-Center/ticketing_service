import { describe, expect, it } from "vitest";
import { createRateLimiter } from "./rate-limit";

describe("createRateLimiter", () => {
  it("lets `limit` requests through per window, per key, then says when to retry", () => {
    const l = createRateLimiter({ limit: 3, windowMs: 60_000 });
    expect(l.check("a", 0)).toEqual({ ok: true, remaining: 2 });
    l.check("a", 10_000);
    l.check("a", 20_000);
    expect(l.check("a", 30_000)).toEqual({ ok: false, retryAfterSeconds: 30 });
    expect(l.check("b", 30_000)).toMatchObject({ ok: true });
    // The first request leaves the window at 60 s.
    expect(l.check("a", 60_001)).toMatchObject({ ok: true });
  });

  it("does not count refused requests", () => {
    const l = createRateLimiter({ limit: 1, windowMs: 1000 });
    l.check("a", 0);
    for (let t = 1; t < 1000; t += 100) expect(l.check("a", t).ok).toBe(false);
    expect(l.check("a", 1000).ok).toBe(true);
  });
});

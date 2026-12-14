/**
 * Requests per client per minute (2026-12-14: 60 for HRIS). A sliding window
 * kept in this process's memory: the app runs as one container, so one map is
 * every request. A restart forgets it, which only ever lets a caller in.
 *
 * Pure apart from the map it holds; the clock is passed in.
 */
export type RateLimitResult = { ok: true; remaining: number } | { ok: false; retryAfterSeconds: number };

export function createRateLimiter({ limit, windowMs }: { limit: number; windowMs: number }) {
  const hits = new Map<string, number[]>();
  return {
    check(key: string, now: number): RateLimitResult {
      const recent = (hits.get(key) ?? []).filter((t) => t > now - windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) };
      }
      recent.push(now);
      hits.set(key, recent);
      return { ok: true, remaining: limit - recent.length };
    },
    reset() {
      hits.clear();
    },
  };
}

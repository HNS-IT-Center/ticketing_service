import { createHash, randomBytes } from "node:crypto";

/**
 * Tokens for systems that read this app through /api/v1 (2026-12-14, HRIS).
 *
 * A token is shown once, when it is made or replaced, and only its SHA-256 is
 * stored: a database copy cannot be used to call the API, and a lost token is
 * replaced rather than recovered. Pure (no database), so the actions, the
 * route check and the tests share it. Server only in practice (node:crypto);
 * what a browser may import is in ./scopes.ts.
 */

const TOKEN_PREFIX = "hns_";

/** 32 random bytes — 256 bits — after a recognisable prefix. */
export function generateApiToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

/** What is stored: the token's SHA-256, hex. */
export function hashApiToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** The first characters, kept to tell which token a system holds. Too short to guess the rest from. */
export function tokenDisplayPrefix(token: string): string {
  return token.slice(0, TOKEN_PREFIX.length + 6);
}

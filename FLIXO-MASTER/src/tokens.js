import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const ACCESS_TOKEN_BYTES = 32;
const MAX_TOKEN_LENGTH = 128;

/** Creates an opaque bearer token for a single service request. */
export function createAccessToken() {
  return randomBytes(ACCESS_TOKEN_BYTES).toString("base64url");
}

/** Tokens are stored only as SHA-256 hashes so a store leak cannot expose them. */
export function hashAccessToken(token) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Constant-time comparison of a presented token against a stored hash. */
export function verifyAccessToken(token, expectedHash) {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    return false;
  }
  if (typeof expectedHash !== "string" || expectedHash.length !== 64) {
    return false;
  }
  const actual = Buffer.from(hashAccessToken(token), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

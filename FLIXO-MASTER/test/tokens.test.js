import test from "node:test";
import assert from "node:assert/strict";
import { createAccessToken, hashAccessToken, verifyAccessToken } from "../src/tokens.js";

test("access tokens are 256-bit base64url strings and are unique", () => {
  const tokens = new Set();
  for (let index = 0; index < 200; index += 1) {
    const token = createAccessToken();
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    tokens.add(token);
  }
  assert.equal(tokens.size, 200);
});

test("hashing is deterministic and produces a 64 character digest", () => {
  const token = createAccessToken();
  const hash = hashAccessToken(token);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hashAccessToken(token), hash);
  assert.notEqual(hashAccessToken(createAccessToken()), hash);
});

test("verify accepts the matching token only", () => {
  const token = createAccessToken();
  const hash = hashAccessToken(token);
  assert.equal(verifyAccessToken(token, hash), true);
  assert.equal(verifyAccessToken(createAccessToken(), hash), false);
  assert.equal(verifyAccessToken(`${token}x`, hash), false);
});

test("verify rejects malformed input without throwing", () => {
  const hash = hashAccessToken(createAccessToken());
  for (const value of [undefined, null, "", 42, {}, "x".repeat(129)]) {
    assert.equal(verifyAccessToken(value, hash), false);
  }
  for (const stored of [undefined, null, "", "short", "z".repeat(64)]) {
    assert.equal(verifyAccessToken(createAccessToken(), stored), false);
  }
});

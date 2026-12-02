import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker from "../worker.js";

const SERVICE_SECRET = "service-secret-0123456789abcdef0123456789";
const TOKEN_SECRET = "user-token-secret-0123456789abcdef";
const FAL_KEY = "test-fal-key";
const ID = "12345678-1234-4234-8234-123456789abc";
const STATUS_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}/status`;
const RESPONSE_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}`;
const PRODUCTION_ORIGIN = "https://app.minijoy.example";

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function token(claims, { secret = TOKEN_SECRET, header = { alg: "HS256", typ: "JWT" } } = {}) {
  const encodedHeader = base64url(JSON.stringify(header));
  const encodedPayload = base64url(JSON.stringify(claims));
  const signature = createHmac("sha256", secret)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest("base64url");
  return `${encodedHeader}.${encodedPayload}.${signature}`;
}

function claims(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: "minijoy-ai",
    aud: "minijoy-api",
    sub: "user-123",
    iat: now,
    exp: now + 300,
    scope: "video:generate video:read",
    ...overrides,
  };
}

function request(path, { method = "GET", body, bearer, origin, secret } = {}) {
  const headers = new Headers();
  if (secret) headers.set("x-minijoy-secret", secret);
  if (bearer) headers.set("authorization", `Bearer ${bearer}`);
  if (origin) headers.set("origin", origin);
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request(`https://minijoy.test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function env(overrides = {}) {
  return {
    MINIJOY_API_SECRET: SERVICE_SECRET,
    MINIJOY_USER_TOKEN_SECRET: TOKEN_SECRET,
    FAL_API_KEY: FAL_KEY,
    ...overrides,
  };
}

function falStub() {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json({
      request_id: ID,
      status: "IN_QUEUE",
      status_url: STATUS_URL,
      response_url: RESPONSE_URL,
    });
  };
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

test("valid end-user token with video:generate can submit a job", async () => {
  const stub = falStub();
  try {
    const response = await worker.fetch(request("/api/generate", {
      method: "POST",
      body: { prompt: "A friendly cartoon bear" },
      bearer: token(claims()),
    }), env());
    assert.equal(response.status, 202);
    assert.equal(stub.calls.length, 1);
    assert.equal((await response.json()).requestId, ID);
  } finally {
    stub.restore();
  }
});

test("end-user token with the video:read scope can poll status", async () => {
  const stub = falStub();
  try {
    const response = await worker.fetch(request(
      `/api/status/${ID}?model=fal-ai/pixverse/v6/text-to-video`,
      { bearer: token(claims({ scope: "video:read" })) }
    ), env());
    assert.equal(response.status, 200);
    assert.equal(stub.calls.length, 1);
  } finally {
    stub.restore();
  }
});

test("end-user token without the required scope is rejected with 403", async () => {
  const stub = falStub();
  try {
    const generate = await worker.fetch(request("/api/generate", {
      method: "POST",
      body: { prompt: "A friendly cartoon bear" },
      bearer: token(claims({ scope: "video:read" })),
    }), env());
    assert.equal(generate.status, 403);
    assert.match((await generate.json()).error, /scope/i);

    const status = await worker.fetch(request(
      `/api/status/${ID}?model=fal-ai/pixverse/v6/text-to-video`,
      { bearer: token(claims({ scope: "video:generate" })) }
    ), env());
    assert.equal(status.status, 403);
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
  }
});

test("requests with no credentials get 401 and a Bearer challenge", async () => {
  const response = await worker.fetch(request("/api/generate", {
    method: "POST", body: { prompt: "A friendly cartoon bear" },
  }), env());
  assert.equal(response.status, 401);
  assert.match(response.headers.get("www-authenticate"), /^Bearer /);
});

test("expired, not-yet-valid, and wrong-audience tokens are rejected", async () => {
  const now = Math.floor(Date.now() / 1000);
  const cases = [
    claims({ exp: now - 3600 }),
    claims({ nbf: now + 3600 }),
    claims({ aud: "some-other-api" }),
    claims({ iss: "some-other-issuer" }),
    claims({ sub: "" }),
  ];
  for (const value of cases) {
    const response = await worker.fetch(request("/api/generate", {
      method: "POST", body: { prompt: "A cartoon bear" }, bearer: token(value),
    }), env());
    assert.equal(response.status, 401, JSON.stringify(value));
  }
});

test("tokens signed with the wrong secret or with alg none are rejected", async () => {
  const wrongSecret = await worker.fetch(request("/api/generate", {
    method: "POST",
    body: { prompt: "A cartoon bear" },
    bearer: token(claims(), { secret: "attacker-secret-0123456789abcdef" }),
  }), env());
  assert.equal(wrongSecret.status, 401);

  const unsigned = token(claims(), { header: { alg: "none", typ: "JWT" } });
  const algNone = await worker.fetch(request("/api/generate", {
    method: "POST", body: { prompt: "A cartoon bear" }, bearer: unsigned,
  }), env());
  assert.equal(algNone.status, 401);
});

test("a tampered payload invalidates the signature", async () => {
  const valid = token(claims({ scope: "video:read" }));
  const [header, , signature] = valid.split(".");
  const forged = base64url(JSON.stringify(claims()));
  const response = await worker.fetch(request("/api/generate", {
    method: "POST",
    body: { prompt: "A cartoon bear" },
    bearer: `${header}.${forged}.${signature}`,
  }), env());
  assert.equal(response.status, 401);
});

test("audience arrays containing the expected value are accepted", async () => {
  const stub = falStub();
  try {
    const response = await worker.fetch(request("/api/generate", {
      method: "POST",
      body: { prompt: "A cartoon bear" },
      bearer: token(claims({ aud: ["minijoy-api", "minijoy-web"] })),
    }), env());
    assert.equal(response.status, 202);
  } finally {
    stub.restore();
  }
});

test("a short token secret is refused even for a correctly signed token", async () => {
  const shortSecret = "too-short";
  const response = await worker.fetch(request("/api/generate", {
    method: "POST",
    body: { prompt: "A cartoon bear" },
    bearer: token(claims(), { secret: shortSecret }),
  }), env({ MINIJOY_USER_TOKEN_SECRET: shortSecret }));
  assert.equal(response.status, 401);
});

test("shared-secret service callers still bypass user scopes", async () => {
  const stub = falStub();
  try {
    const response = await worker.fetch(request("/api/generate", {
      method: "POST", body: { prompt: "A cartoon bear" }, secret: SERVICE_SECRET,
    }), env());
    assert.equal(response.status, 202);
  } finally {
    stub.restore();
  }
});

test("a non-Bearer authorization header is rejected", async () => {
  const headers = new Headers({ authorization: `Basic ${Buffer.from("a:b").toString("base64")}` });
  const response = await worker.fetch(new Request("https://minijoy.test/api/generate", {
    method: "POST", headers, body: JSON.stringify({ prompt: "A cartoon bear" }),
  }), env());
  assert.equal(response.status, 401);
});

test("CORS reflects an exact production origin and never emits a wildcard", async () => {
  const response = await worker.fetch(request("/health", { origin: PRODUCTION_ORIGIN }), env({
    MINIJOY_ALLOWED_ORIGINS: `https://other.example, ${PRODUCTION_ORIGIN}`,
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), PRODUCTION_ORIGIN);
  assert.match(response.headers.get("vary"), /Origin/i);
  assert.notEqual(response.headers.get("access-control-allow-origin"), "*");
});

test("CORS rejects an origin that is not allowlisted", async () => {
  const response = await worker.fetch(request("/health", {
    origin: "https://attacker.example",
  }), env({ MINIJOY_ALLOWED_ORIGINS: PRODUCTION_ORIGIN }));
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("preflight returns 204 for an allowlisted origin and 403 otherwise", async () => {
  const allowed = await worker.fetch(request("/api/generate", {
    method: "OPTIONS", origin: PRODUCTION_ORIGIN,
  }), env({ MINIJOY_ALLOWED_ORIGINS: PRODUCTION_ORIGIN }));
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("access-control-allow-origin"), PRODUCTION_ORIGIN);
  assert.match(allowed.headers.get("access-control-allow-headers"), /authorization/i);

  const denied = await worker.fetch(request("/api/generate", {
    method: "OPTIONS", origin: "https://attacker.example",
  }), env({ MINIJOY_ALLOWED_ORIGINS: PRODUCTION_ORIGIN }));
  assert.equal(denied.status, 403);
});

test("same-origin requests are allowed without an allowlist entry", async () => {
  const response = await worker.fetch(request("/health", {
    origin: "https://minijoy.test",
  }), env());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://minijoy.test");
});

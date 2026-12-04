import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";
import {
  MAX_BODY_BYTES,
  MIN_TOKEN_LENGTH,
  parseAllowedOrigins,
  redact,
  timingSafeEqual
} from "./security.js";

const TOKEN = `owner-${"a1b2c3d4".repeat(4)}`;
const API_KEY = "sk-test-LEAKCANARY0123456789abcdef";
const ORIGIN = "https://owner.example.test";
const PROVIDER_URL = "https://api.provider.test/v1/responses";

const PLAN = {
  commandSummary: "Weekly content plan",
  specialistId: "pilot-002",
  taskBrief: "Seven-day content calendar for a coffee shop",
  ownerApprovalRequired: true
};

function env(overrides = {}) {
  return {
    FLIXO_OWNER_TOKEN: TOKEN,
    FLIXO_AI_API_URL: PROVIDER_URL,
    FLIXO_AI_API_KEY: API_KEY,
    FLIXO_AI_MODEL: "test-model",
    FLIXO_ALLOWED_ORIGINS: ORIGIN,
    ...overrides
  };
}

function request(path, { method = "GET", token, origin, body, rawBody } = {}) {
  const headers = new Headers();
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (origin) headers.set("origin", origin);
  const payload = rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body);
  if (payload !== undefined) headers.set("content-type", "application/json");
  return new Request(`https://flixo.test${path}`, { method, headers, body: payload });
}

function providerReply({ status = 200, payload = { output_text: JSON.stringify(PLAN) } } = {}) {
  return new Response(typeof payload === "string" ? payload : JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" }
  });
}

/** Replace the global fetch used by ../brain.js with an in-memory provider. */
async function withProvider(handler, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(url, init);
  };
  try {
    const result = await run(calls);
    return { result, calls };
  } finally {
    globalThis.fetch = original;
  }
}

function assertNoSecret(text) {
  assert.ok(!text.includes(API_KEY), `response leaked FLIXO_AI_API_KEY: ${text}`);
  assert.ok(!text.includes(TOKEN), `response leaked FLIXO_OWNER_TOKEN: ${text}`);
  assert.ok(!text.includes("LEAKCANARY"), `response leaked a secret-shaped fragment: ${text}`);
}

// ---------------------------------------------------------------------------
// /api/health disclosure
// ---------------------------------------------------------------------------

test("health is public and exposes only configuration flags", async () => {
  const response = await worker.fetch(request("/api/health"), env());
  const text = await response.text();
  assert.equal(response.status, 200);
  assertNoSecret(text);
  assert.deepEqual(JSON.parse(text), {
    ok: true,
    service: "FLIXO Command Center API",
    aiConfigured: true,
    ownerAuthConfigured: true
  });
});

test("health reports missing configuration without leaking values", async () => {
  const response = await worker.fetch(request("/api/health"), {});
  const text = await response.text();
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(text), {
    ok: true,
    service: "FLIXO Command Center API",
    aiConfigured: false,
    ownerAuthConfigured: false
  });
});

test("health reports a too-short owner token as not configured", async () => {
  const response = await worker.fetch(request("/api/health"), env({ FLIXO_OWNER_TOKEN: "short-token" }));
  const data = await response.json();
  assert.equal(data.ownerAuthConfigured, false);
  assert.equal(data.ok, true);
});

// ---------------------------------------------------------------------------
// Owner token enforcement
// ---------------------------------------------------------------------------

test("command requires the owner token and never reaches the provider", async () => {
  await withProvider(() => providerReply(), async (calls) => {
    const response = await worker.fetch(request("/api/command", {
      method: "POST",
      body: { command: "plan my week" }
    }), env());
    assert.equal(response.status, 401);
    assert.equal(calls.length, 0, "provider must not be called before authorization");
  });
});

test("execute requires the owner token", async () => {
  await withProvider(() => providerReply(), async (calls) => {
    const response = await worker.fetch(request("/api/execute", {
      method: "POST",
      body: { approval: true, specialistId: "pilot-002", brief: "x" }
    }), env());
    assert.equal(response.status, 401);
    assert.equal(calls.length, 0);
  });
});

test("non-matching owner tokens are rejected", async () => {
  // Header values are OWS-trimmed by the platform, so padding is not a meaningful variant.
  const variants = [
    TOKEN.slice(0, -1),
    TOKEN.slice(1),
    TOKEN.toUpperCase(),
    `${TOKEN}x`,
    `x${TOKEN}`,
    `Bearer ${TOKEN}`,
    `Basic ${TOKEN}`
  ];
  for (const token of variants) {
    const response = await worker.fetch(request("/api/command", {
      method: "POST",
      token,
      body: { command: "plan my week" }
    }), env());
    assert.equal(response.status, 401, `token variant must be rejected: ${JSON.stringify(token)}`);
  }
});

test("a configured token shorter than the minimum fails closed", async () => {
  const short = "a".repeat(MIN_TOKEN_LENGTH - 1);
  const response = await worker.fetch(request("/api/command", {
    method: "POST",
    token: short,
    body: { command: "plan my week" }
  }), env({ FLIXO_OWNER_TOKEN: short }));
  assert.equal(response.status, 401);
});

test("the exact owner token is accepted", async () => {
  await withProvider(() => providerReply(), async () => {
    const response = await worker.fetch(request("/api/command", {
      method: "POST",
      token: TOKEN,
      body: { command: "plan my week" }
    }), env());
    assert.equal(response.status, 200);
  });
});

test("timingSafeEqual matches only identical byte sequences", () => {
  assert.equal(timingSafeEqual("abc", "abc"), true);
  assert.equal(timingSafeEqual("abc", "abd"), false);
  assert.equal(timingSafeEqual("abc", "abcd"), false);
  assert.equal(timingSafeEqual("abc", ""), false);
  assert.equal(timingSafeEqual(null, "abc"), false);
  assert.equal(timingSafeEqual(TOKEN, `${TOKEN.slice(0, -1)}z`), false);
});

// ---------------------------------------------------------------------------
// Secret disclosure through errors
// ---------------------------------------------------------------------------

test("provider error bodies are not forwarded to the caller", async () => {
  await withProvider(
    () => providerReply({
      status: 401,
      payload: { error: { message: `Incorrect API key provided: ${API_KEY}` } }
    }),
    async () => {
      const response = await worker.fetch(request("/api/command", {
        method: "POST",
        token: TOKEN,
        body: { command: "plan my week" }
      }), env());
      const text = await response.text();
      assert.equal(response.status, 502);
      assertNoSecret(text);
      assert.ok(!text.includes("detail"), `raw provider detail must not be forwarded: ${text}`);
      assert.ok(!text.includes("Incorrect API key"), `provider message must not be forwarded: ${text}`);
      const data = JSON.parse(text);
      assert.equal(data.ok, false);
      assert.equal(data.status, "provider_error");
      assert.equal(data.httpStatus, 401);
      assert.match(data.error, /provider/i);
    }
  );
});

test("exceptions carrying secrets are redacted", async () => {
  await withProvider(
    () => {
      throw new Error(`connect ECONNREFUSED ${PROVIDER_URL}?key=${API_KEY} token=${TOKEN}`);
    },
    async () => {
      const response = await worker.fetch(request("/api/command", {
        method: "POST",
        token: TOKEN,
        body: { command: "plan my week" }
      }), env());
      const text = await response.text();
      assert.equal(response.status, 400);
      assertNoSecret(text);
    }
  );
});

test("malformed JSON bodies are rejected without echoing the payload", async () => {
  const response = await worker.fetch(request("/api/command", {
    method: "POST",
    token: TOKEN,
    rawBody: `{"command": "x", "key": "${API_KEY}"`
  }), env());
  const text = await response.text();
  assert.equal(response.status, 400);
  assertNoSecret(text);
  assert.match(JSON.parse(text).error, /JSON/i);
});

test("oversized bodies are rejected", async () => {
  const response = await worker.fetch(request("/api/command", {
    method: "POST",
    token: TOKEN,
    rawBody: JSON.stringify({ command: "a".repeat(MAX_BODY_BYTES + 100) })
  }), env());
  const text = await response.text();
  assert.equal(response.status, 400);
  assert.match(JSON.parse(text).error, /too large/i);
});

test("provider credentials are sent server-side and never returned", async () => {
  const { result } = await withProvider(() => providerReply(), async (calls) => {
    const response = await worker.fetch(request("/api/command", {
      method: "POST",
      token: TOKEN,
      body: { command: "plan my week" }
    }), env());
    const text = await response.text();
    assert.equal(response.status, 200);
    assertNoSecret(text);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, PROVIDER_URL);
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${API_KEY}`);
    const data = JSON.parse(text);
    assert.equal(data.ok, true);
    assert.equal(data.plan.specialistId, "pilot-002");
    assert.equal(data.externalActionTaken, false);
    return data;
  });
  assert.equal(result.ok, true);
});

// ---------------------------------------------------------------------------
// CORS: exact origin only
// ---------------------------------------------------------------------------

test("CORS echoes an exact configured origin with Vary", async () => {
  const response = await worker.fetch(request("/api/health", { origin: ORIGIN }), env());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(response.headers.get("vary"), "Origin");
  assert.equal(response.headers.get("access-control-allow-credentials"), null);
});

test("CORS rejects look-alike, wrong-scheme, opaque and suffixed origins", async () => {
  const variants = [
    "https://evil.test",
    "http://owner.example.test",
    "https://owner.example.test.evil.test",
    "https://owner.example.test/",
    "https://sub.owner.example.test",
    "null",
    "https://owner.example.test:8443"
  ];
  for (const origin of variants) {
    const response = await worker.fetch(request("/api/health", { origin }), env());
    assert.equal(response.status, 403, `origin must be rejected: ${origin}`);
    assert.equal(response.headers.get("access-control-allow-origin"), null, `no ACAO for ${origin}`);
  }
});

test("CORS wildcard configuration fails closed", async () => {
  const response = await worker.fetch(
    request("/api/health", { origin: "https://evil.test" }),
    env({ FLIXO_ALLOWED_ORIGINS: "*" })
  );
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("CORS allows the Worker's own origin", async () => {
  const response = await worker.fetch(request("/api/health", { origin: "https://flixo.test" }), env());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://flixo.test");
});

test("requests without an Origin header receive no CORS headers", async () => {
  const response = await worker.fetch(request("/api/health"), env());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("parseAllowedOrigins keeps only exact http(s) origins", () => {
  const origins = parseAllowedOrigins({
    FLIXO_ALLOWED_ORIGINS: [
      "https://a.example",
      "https://b.example/",
      " https://c.example ",
      "*",
      "https://d.example/path",
      "null",
      "file:///tmp",
      "HTTPS://E.EXAMPLE",
      "https://f.example?x=1"
    ].join(",")
  });
  // Uppercase config entries are normalised to their canonical lowercase origin.
  assert.deepEqual([...origins].sort(), [
    "https://a.example",
    "https://b.example",
    "https://c.example",
    "https://e.example"
  ]);
});

test("redact strips configured values and secret-shaped fragments", () => {
  const text = redact(`key=${API_KEY} auth=Bearer ${TOKEN} raw=sk-abcdefgh12345678`, env());
  assert.ok(!text.includes(API_KEY));
  assert.ok(!text.includes(TOKEN));
  assert.ok(!text.includes("sk-abcdefgh12345678"));
  assert.match(text, /\[redacted\]/);
});

// ---------------------------------------------------------------------------
// Routing, preflight and headers
// ---------------------------------------------------------------------------

test("preflight is answered only for known paths", async () => {
  const known = await worker.fetch(request("/api/command", { method: "OPTIONS", origin: ORIGIN }), env());
  assert.equal(known.status, 204);
  assert.match(known.headers.get("access-control-allow-methods"), /POST/);
  assert.match(known.headers.get("access-control-allow-methods"), /GET/);
  assert.equal(known.headers.get("access-control-allow-origin"), ORIGIN);

  const unknown = await worker.fetch(request("/nope", { method: "OPTIONS", origin: ORIGIN }), env());
  assert.equal(unknown.status, 404);
});

test("preflight from a disallowed origin is refused", async () => {
  const response = await worker.fetch(
    request("/api/command", { method: "OPTIONS", origin: "https://evil.test" }),
    env()
  );
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("only POST on owner paths is routable", async () => {
  const cases = [
    ["GET", "/api/command"],
    ["PUT", "/api/command"],
    ["DELETE", "/api/execute"],
    ["POST", "/api/health"],
    ["GET", "/api/execute"],
    ["POST", "/"],
    ["GET", "/api/unknown"]
  ];
  for (const [method, path] of cases) {
    const response = await worker.fetch(request(path, {
      method,
      token: TOKEN,
      body: method === "POST" ? { command: "x" } : undefined
    }), env());
    assert.equal(response.status, 404, `${method} ${path} must be 404`);
  }
});

test("json responses carry no-store and nosniff headers", async () => {
  const response = await worker.fetch(request("/api/health"), env());
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.headers.get("content-type"), /application\/json/);
});

// ---------------------------------------------------------------------------
// Approval boundary
// ---------------------------------------------------------------------------

test("execute refuses to run without explicit approval", async () => {
  await withProvider(() => providerReply(), async (calls) => {
    const response = await worker.fetch(request("/api/execute", {
      method: "POST",
      token: TOKEN,
      body: { specialistId: "pilot-002", brief: "Seven-day calendar" }
    }), env());
    const text = await response.text();
    assert.equal(response.status, 400);
    assert.equal(calls.length, 0, "no provider call without approval");
    const data = JSON.parse(text);
    assert.equal(data.status, "approval_required");
    assert.match(data.error, /approval/i);
    assertNoSecret(text);
  });
});

test("execute rejects an unavailable specialist", async () => {
  await withProvider(() => providerReply(), async (calls) => {
    const response = await worker.fetch(request("/api/execute", {
      method: "POST",
      token: TOKEN,
      body: { approval: true, specialistId: "pilot-999", brief: "anything" }
    }), env());
    const data = await response.json();
    assert.equal(response.status, 400);
    assert.equal(data.status, "unknown_or_unavailable_specialist");
    assert.equal(calls.length, 0);
  });
});

test("execute runs an approved specialist", async () => {
  await withProvider(() => providerReply(), async (calls) => {
    const response = await worker.fetch(request("/api/execute", {
      method: "POST",
      token: TOKEN,
      body: { approval: true, specialistId: "pilot-002", brief: "Seven-day calendar for a cafe" }
    }), env());
    const text = await response.text();
    assert.equal(response.status, 200);
    assertNoSecret(text);
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(text).ok, true);
  });
});

test("owner paths report missing provider configuration without leaking", async () => {
  const response = await worker.fetch(request("/api/command", {
    method: "POST",
    token: TOKEN,
    body: { command: "plan my week" }
  }), env({ FLIXO_AI_API_KEY: "" }));
  const text = await response.text();
  assert.equal(response.status, 503);
  assert.equal(JSON.parse(text).status, "brain_not_configured");
  assertNoSecret(text);
});

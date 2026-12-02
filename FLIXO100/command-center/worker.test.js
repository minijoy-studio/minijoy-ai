import { describe, it } from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";
import {
  MAX_BODY_BYTES,
  MIN_TOKEN_LENGTH,
  parseAllowedOrigins,
  redact,
  timingSafeEqual
} from "./security.js";

const BASE = "https://command-center.example.test";
const OWNER_TOKEN = "owner-token-0123456789-0123456789-0123456789";
const AI_URL = "https://api.example.test/v1/responses";
const AI_KEY = "sk-test-not-a-real-key";
const AI_MODEL = "test-model";
const SERVICE_NAME = "FLIXO Command Center API";

function configuredEnv(overrides = {}) {
  return {
    FLIXO_OWNER_TOKEN: OWNER_TOKEN,
    FLIXO_AI_API_URL: AI_URL,
    FLIXO_AI_API_KEY: AI_KEY,
    FLIXO_AI_MODEL: AI_MODEL,
    ...overrides
  };
}

function makeRequest(path, { method = "GET", origin, token, authorization, body, rawBody, url } = {}) {
  const headers = new Headers();
  if (origin !== undefined) headers.set("Origin", origin);
  if (authorization !== undefined) headers.set("Authorization", authorization);
  else if (token !== undefined) headers.set("Authorization", `Bearer ${token}`);

  let payload;
  if (rawBody !== undefined) {
    payload = rawBody;
    headers.set("Content-Type", "application/json");
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers.set("Content-Type", "application/json");
  }

  return new Request(url || `${BASE}${path}`, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : payload
  });
}

// Replace global fetch so director/brain provider calls never leave the process.
function mockAiFetch(t, handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const call = { url: String(input), init };
    calls.push(call);
    return handler(call);
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

function planResponse(plan) {
  return Response.json({ output_text: JSON.stringify(plan) });
}

const samplePlan = {
  commandSummary: "Launch a bakery social campaign",
  specialistId: "pilot-002",
  taskBrief: "Seven-day content calendar for a bakery",
  whyThisSpecialist: "The task is content planning.",
  missingInformation: [],
  riskNotes: [],
  ownerApprovalRequired: true,
  nextStep: "Owner reviews the proposal."
};

describe("GET /api/health config reporting", () => {
  it("is public and reports everything unconfigured when env is empty", async () => {
    const response = await worker.fetch(makeRequest("/api/health"), {});
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.ok, true);
    assert.equal(data.service, SERVICE_NAME);
    assert.equal(data.aiConfigured, false);
    assert.equal(data.ownerAuthConfigured, false);
  });

  it("reports AI and owner auth as configured when all values are present", async () => {
    const response = await worker.fetch(makeRequest("/api/health"), configuredEnv());
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.ok, true);
    assert.equal(data.aiConfigured, true);
    assert.equal(data.ownerAuthConfigured, true);
  });

  it("treats the owner token length boundary of 32 as the minimum", async () => {
    const short = await worker.fetch(
      makeRequest("/api/health"),
      configuredEnv({ FLIXO_OWNER_TOKEN: "a".repeat(31) })
    );
    assert.equal((await short.json()).ownerAuthConfigured, false);

    const exact = await worker.fetch(
      makeRequest("/api/health"),
      configuredEnv({ FLIXO_OWNER_TOKEN: "a".repeat(32) })
    );
    assert.equal((await exact.json()).ownerAuthConfigured, true);
  });

  it("reports AI unconfigured when any provider value is missing", async () => {
    for (const key of ["FLIXO_AI_API_URL", "FLIXO_AI_API_KEY", "FLIXO_AI_MODEL"]) {
      const env = configuredEnv();
      delete env[key];
      const response = await worker.fetch(makeRequest("/api/health"), env);
      assert.equal(
        (await response.json()).aiConfigured,
        false,
        `${key} missing should make aiConfigured false`
      );
    }
  });

  it("does not leak the owner token or AI key in the response body", async () => {
    const response = await worker.fetch(makeRequest("/api/health"), configuredEnv());
    const text = await response.text();
    assert.equal(text.includes(OWNER_TOKEN), false);
    assert.equal(text.includes(AI_KEY), false);
  });

  it("marks responses no-store", async () => {
    const response = await worker.fetch(makeRequest("/api/health"), {});
    assert.equal(response.headers.get("cache-control"), "no-store");
  });
});

describe("owner-token authorization", () => {
  for (const path of ["/api/command", "/api/execute"]) {
    it(`rejects ${path} without an Authorization header`, async () => {
      const response = await worker.fetch(
        makeRequest(path, { method: "POST", body: { command: "x" } }),
        configuredEnv()
      );
      assert.equal(response.status, 401);
      const data = await response.json();
      assert.equal(data.ok, false);
      assert.match(data.error, /authorization/i);
    });
  }

  it("rejects a wrong bearer token", async () => {
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: "not-the-owner-token", body: { command: "x" } }),
      configuredEnv()
    );
    assert.equal(response.status, 401);
  });

  it("requires the exact case-sensitive 'Bearer ' prefix", async () => {
    for (const authorization of [
      `bearer ${OWNER_TOKEN}`,
      OWNER_TOKEN,
      `Bearer${OWNER_TOKEN}`,
      "Bearer "
    ]) {
      const response = await worker.fetch(
        makeRequest("/api/command", { method: "POST", authorization, body: { command: "x" } }),
        configuredEnv()
      );
      assert.equal(response.status, 401, `authorization "${authorization}" must be rejected`);
    }
  });

  it("rejects a matching token when the configured secret is shorter than 32 chars", async () => {
    const shortToken = "a".repeat(31);
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: shortToken, body: { command: "x" } }),
      configuredEnv({ FLIXO_OWNER_TOKEN: shortToken })
    );
    assert.equal(response.status, 401);
  });

  it("rejects when the owner token is not configured", async () => {
    const env = configuredEnv();
    delete env.FLIXO_OWNER_TOKEN;
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: OWNER_TOKEN, body: { command: "x" } }),
      env
    );
    assert.equal(response.status, 401);
  });

  it("checks authorization before AI configuration", async () => {
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: "wrong", body: { command: "x" } }),
      configuredEnv({ FLIXO_AI_API_URL: "", FLIXO_AI_API_KEY: "", FLIXO_AI_MODEL: "" })
    );
    assert.equal(response.status, 401);
  });

  for (const path of ["/api/command", "/api/execute"]) {
    it(`returns 503 brain_not_configured for ${path} when AI settings are missing but auth is valid`, async () => {
      const env = configuredEnv();
      delete env.FLIXO_AI_API_URL;
      const response = await worker.fetch(
        makeRequest(path, { method: "POST", token: OWNER_TOKEN, body: { command: "x" } }),
        env
      );
      assert.equal(response.status, 503);
      const data = await response.json();
      assert.equal(data.ok, false);
      assert.equal(data.status, "brain_not_configured");
    });
  }

  it("accepts the owner token and returns a director proposal for /api/command", async (t) => {
    const calls = mockAiFetch(t, () => planResponse(samplePlan));
    const response = await worker.fetch(
      makeRequest("/api/command", {
        method: "POST",
        token: OWNER_TOKEN,
        body: { command: "Plan a bakery launch", language: "en" }
      }),
      configuredEnv()
    );

    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.ok, true);
    assert.equal(data.status, "director_proposal_ready_for_owner_review");
    assert.equal(data.plan.specialistId, "pilot-002");
    assert.equal(data.externalActionTaken, false);
    assert.equal(data.requiresHumanApproval, true);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, AI_URL);
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${AI_KEY}`);
    assert.equal(JSON.parse(calls[0].init.body).model, AI_MODEL);
  });

  it("maps a provider failure on /api/command to 502", async (t) => {
    mockAiFetch(t, () => new Response("provider down", { status: 500 }));
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: OWNER_TOKEN, body: { command: "Plan launch" } }),
      configuredEnv()
    );
    assert.equal(response.status, 502);
    const data = await response.json();
    assert.equal(data.ok, false);
    assert.equal(data.status, "provider_error");
  });

  it("returns 400 for an invalid owner command", async (t) => {
    const calls = mockAiFetch(t, () => planResponse(samplePlan));
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: OWNER_TOKEN, body: { command: "   " } }),
      configuredEnv()
    );
    assert.equal(response.status, 400);
    assert.equal((await response.json()).status, "request_error");
    assert.equal(calls.length, 0);
  });

  it("returns 400 when /api/execute is called without explicit approval", async (t) => {
    const calls = mockAiFetch(t, () => planResponse(samplePlan));
    const response = await worker.fetch(
      makeRequest("/api/execute", {
        method: "POST",
        token: OWNER_TOKEN,
        body: { specialistId: "pilot-002", brief: "Bakery calendar" }
      }),
      configuredEnv()
    );
    assert.equal(response.status, 400);
    assert.equal((await response.json()).status, "approval_required");
    assert.equal(calls.length, 0);
  });

  it("runs an approved specialist on /api/execute", async (t) => {
    const calls = mockAiFetch(t, () =>
      planResponse({ summary: "Draft calendar", deliverable: "Seven-day calendar" })
    );
    const response = await worker.fetch(
      makeRequest("/api/execute", {
        method: "POST",
        token: OWNER_TOKEN,
        body: { approval: true, specialistId: "pilot-002", brief: "Bakery launch", language: "en" }
      }),
      configuredEnv()
    );
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.ok, true);
    assert.equal(data.status, "plan_ready_for_review");
    assert.equal(calls.length, 1);
  });

  it("returns 400 for an unknown specialist", async (t) => {
    mockAiFetch(t, () => planResponse(samplePlan));
    const response = await worker.fetch(
      makeRequest("/api/execute", {
        method: "POST",
        token: OWNER_TOKEN,
        body: { approval: true, specialistId: "pilot-999", brief: "Anything" }
      }),
      configuredEnv()
    );
    assert.equal(response.status, 400);
    assert.equal((await response.json()).status, "unknown_or_unavailable_specialist");
  });

  it("returns 400 request_error for malformed JSON", async (t) => {
    mockAiFetch(t, () => planResponse(samplePlan));
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: OWNER_TOKEN, rawBody: "{" }),
      configuredEnv()
    );
    assert.equal(response.status, 400);
    assert.equal((await response.json()).status, "request_error");
  });

  it("returns 400 request_error for a body larger than 12000 characters", async (t) => {
    mockAiFetch(t, () => planResponse(samplePlan));
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: OWNER_TOKEN, rawBody: "a".repeat(12001) }),
      configuredEnv()
    );
    assert.equal(response.status, 400);
    const data = await response.json();
    assert.equal(data.status, "request_error");
    assert.match(data.error, /too large/i);
  });

  it("returns 404 for unknown paths and non-POST methods", async () => {
    const unknown = await worker.fetch(
      makeRequest("/api/unknown", { method: "POST", token: OWNER_TOKEN, body: {} }),
      configuredEnv()
    );
    assert.equal(unknown.status, 404);

    const wrongMethod = await worker.fetch(
      makeRequest("/api/command", { token: OWNER_TOKEN }),
      configuredEnv()
    );
    assert.equal(wrongMethod.status, 404);
  });
});

describe("CORS allow-list", () => {
  it("omits CORS headers when no Origin header is sent", async () => {
    const response = await worker.fetch(makeRequest("/api/health"), {});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  });

  it("allows same-origin requests and echoes the origin", async () => {
    const response = await worker.fetch(makeRequest("/api/health", { origin: BASE }), {});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), BASE);
    assert.equal(response.headers.get("vary"), "Origin");
    assert.equal(response.headers.get("access-control-allow-methods"), "GET, POST, OPTIONS");
    assert.equal(response.headers.get("access-control-allow-headers"), "Authorization, Content-Type");
  });

  it("allows exact origins listed in FLIXO_ALLOWED_ORIGINS", async () => {
    const env = { FLIXO_ALLOWED_ORIGINS: " https://one.example.test , https://two.example.test " };
    const response = await worker.fetch(
      makeRequest("/api/health", { origin: "https://two.example.test" }),
      env
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "https://two.example.test");
  });

  it("rejects an origin outside the allow-list with 403", async () => {
    const env = { FLIXO_ALLOWED_ORIGINS: "https://owner.example.test" };
    const response = await worker.fetch(
      makeRequest("/api/health", { origin: "https://evil.example.test" }),
      env
    );
    assert.equal(response.status, 403);
    const data = await response.json();
    assert.equal(data.ok, false);
    assert.match(data.error, /origin not allowed/i);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  });

  it("rejects any origin when the allow-list is empty", async () => {
    const response = await worker.fetch(
      makeRequest("/api/health", { origin: "https://evil.example.test" }),
      {}
    );
    assert.equal(response.status, 403);
  });

  it("does not treat a wildcard entry as allow-all", async () => {
    const env = { FLIXO_ALLOWED_ORIGINS: "*" };
    const response = await worker.fetch(
      makeRequest("/api/health", { origin: "https://evil.example.test" }),
      env
    );
    assert.equal(response.status, 403);
  });

  it("answers preflight OPTIONS for an allowed origin with 204 and CORS headers", async () => {
    const env = { FLIXO_ALLOWED_ORIGINS: "https://owner.example.test" };
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "OPTIONS", origin: "https://owner.example.test" }),
      env
    );
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-origin"), "https://owner.example.test");
    assert.match(response.headers.get("access-control-allow-methods"), /POST/);
    assert.match(response.headers.get("access-control-allow-methods"), /OPTIONS/);
    assert.match(response.headers.get("access-control-allow-headers"), /Authorization/);
    assert.equal(response.headers.get("access-control-max-age"), "600");
  });

  it("rejects preflight OPTIONS from a disallowed origin", async () => {
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "OPTIONS", origin: "https://evil.example.test" }),
      { FLIXO_ALLOWED_ORIGINS: "https://owner.example.test" }
    );
    assert.equal(response.status, 403);
  });

  it("applies CORS headers to authorization failures for allowed origins", async () => {
    const env = configuredEnv({ FLIXO_ALLOWED_ORIGINS: "https://owner.example.test" });
    const response = await worker.fetch(
      makeRequest("/api/command", {
        method: "POST",
        origin: "https://owner.example.test",
        body: { command: "x" }
      }),
      env
    );
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("access-control-allow-origin"), "https://owner.example.test");
  });

  it("blocks a disallowed origin before authorization is evaluated", async () => {
    const response = await worker.fetch(
      makeRequest("/api/command", {
        method: "POST",
        origin: "https://evil.example.test",
        token: OWNER_TOKEN,
        body: { command: "x" }
      }),
      configuredEnv({ FLIXO_ALLOWED_ORIGINS: "https://owner.example.test" })
    );
    assert.equal(response.status, 403);
  });
});

describe("regression: secret handling and request limits", () => {
  it("does not relay provider error bodies or API-key fragments", async (t) => {
    const leaked = "sk-live-SUPERSECRET1234567890";
    mockAiFetch(t, () =>
      new Response(JSON.stringify({ error: `Incorrect API key provided: ${leaked}` }), { status: 401 })
    );
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: OWNER_TOKEN, body: { command: "Plan" } }),
      configuredEnv()
    );
    assert.equal(response.status, 502);
    const text = await response.text();
    assert.equal(text.includes(leaked), false);
    const data = JSON.parse(text);
    assert.equal(data.ok, false);
    assert.equal(data.status, "provider_error");
    assert.equal(data.httpStatus, 401);
    assert.equal("detail" in data, false);
    assert.match(data.error, /provider rejected/i);
  });

  it("redacts secrets from unexpected transport errors", async (t) => {
    const leaked = "sk-live-SUPERSECRET1234567890";
    mockAiFetch(t, () => {
      throw new Error(`connect ECONNREFUSED https://api.example.test/v1?key=${leaked}`);
    });
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: OWNER_TOKEN, body: { command: "Plan" } }),
      configuredEnv()
    );
    assert.equal(response.status, 400);
    const text = await response.text();
    assert.equal(text.includes(leaked), false);
    const data = JSON.parse(text);
    assert.equal(data.status, "request_error");
    assert.match(data.error, /\[redacted\]/);
  });

  it("rejects multibyte bodies over the byte cap even under the character cap", async (t) => {
    const calls = mockAiFetch(t, () => planResponse(samplePlan));
    const raw = JSON.stringify({ command: "Plan", language: "é".repeat(6500) });
    assert.ok(raw.length < MAX_BODY_BYTES, "test body must be under the character count");
    assert.ok(new TextEncoder().encode(raw).length > MAX_BODY_BYTES, "test body must exceed the byte cap");

    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: OWNER_TOKEN, rawBody: raw }),
      configuredEnv()
    );
    assert.equal(response.status, 400);
    const data = await response.json();
    assert.equal(data.status, "request_error");
    assert.match(data.error, /too large/i);
    assert.equal(calls.length, 0);
  });

  it("rejects a null JSON body without leaking internal errors", async (t) => {
    mockAiFetch(t, () => planResponse(samplePlan));
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: OWNER_TOKEN, rawBody: "null" }),
      configuredEnv()
    );
    assert.equal(response.status, 400);
    const data = await response.json();
    assert.equal(data.status, "request_error");
    assert.match(data.error, /JSON object/i);
    assert.equal(/Cannot read propert/.test(data.error), false);
  });

  it("rejects a JSON array body", async (t) => {
    mockAiFetch(t, () => planResponse(samplePlan));
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: OWNER_TOKEN, rawBody: "[]" }),
      configuredEnv()
    );
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /JSON object/i);
  });

  it("rejects equal-length but incorrect owner tokens", async () => {
    const wrong = OWNER_TOKEN.slice(0, -1) + (OWNER_TOKEN.endsWith("a") ? "b" : "a");
    assert.equal(wrong.length, OWNER_TOKEN.length);
    const response = await worker.fetch(
      makeRequest("/api/command", { method: "POST", token: wrong, body: { command: "Plan" } }),
      configuredEnv()
    );
    assert.equal(response.status, 401);
  });
});

describe("CORS preflight and header regression", () => {
  it("returns 404 for a preflight on an unknown path", async () => {
    const response = await worker.fetch(
      makeRequest("/anything", { method: "OPTIONS", origin: "https://owner.example.test" }),
      { FLIXO_ALLOWED_ORIGINS: "https://owner.example.test" }
    );
    assert.equal(response.status, 404);
    assert.match((await response.json()).error, /not found/i);
  });

  it("advertises GET for the health route in preflight", async () => {
    const response = await worker.fetch(
      makeRequest("/api/health", { method: "OPTIONS", origin: "https://owner.example.test" }),
      { FLIXO_ALLOWED_ORIGINS: "https://owner.example.test" }
    );
    assert.equal(response.status, 204);
    assert.equal(response.headers.get("access-control-allow-methods"), "GET, POST, OPTIONS");
  });

  it("sets nosniff and referrer policy on JSON responses", async () => {
    const response = await worker.fetch(makeRequest("/api/health"), {});
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  });

  it("ignores invalid allow-list entries and accepts a trailing slash", async () => {
    for (const value of ["*", "https://owner.example.test/path", "ftp://owner.example.test"]) {
      const response = await worker.fetch(
        makeRequest("/api/health", { origin: "https://owner.example.test" }),
        { FLIXO_ALLOWED_ORIGINS: value }
      );
      assert.equal(response.status, 403, `"${value}" must not allow any origin`);
    }

    const allowed = await worker.fetch(
      makeRequest("/api/health", { origin: "https://owner.example.test" }),
      { FLIXO_ALLOWED_ORIGINS: "https://owner.example.test/" }
    );
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://owner.example.test");
  });
});

describe("security helpers", () => {
  it("compares tokens without early exit", () => {
    assert.equal(timingSafeEqual("abc", "abc"), true);
    assert.equal(timingSafeEqual("abc", "abd"), false);
    assert.equal(timingSafeEqual("abc", "abcd"), false);
    assert.equal(timingSafeEqual("", ""), true);
    assert.equal(timingSafeEqual(null, "x"), false);
  });

  it("redacts configured secrets and secret-shaped fragments", () => {
    const env = {
      FLIXO_OWNER_TOKEN: "o".repeat(40),
      FLIXO_AI_API_KEY: "sk-live-SECRETSECRET1234"
    };
    const text = redact(
      `token=${env.FLIXO_OWNER_TOKEN} key=${env.FLIXO_AI_API_KEY} other=sk-abcdefgh1234`,
      env
    );
    assert.equal(text.includes(env.FLIXO_OWNER_TOKEN), false);
    assert.equal(text.includes(env.FLIXO_AI_API_KEY), false);
    assert.equal(text.includes("sk-abcdefgh1234"), false);
    assert.match(text, /\[redacted\]/);
  });

  it("parses only exact http(s) origins", () => {
    const origins = parseAllowedOrigins({
      FLIXO_ALLOWED_ORIGINS: " https://a.example ,https://b.example/ ,*,https://c.example/path,ftp://d.example "
    });
    assert.deepEqual([...origins].sort(), ["https://a.example", "https://b.example"]);
  });

  it("exposes the documented limits", () => {
    assert.equal(MAX_BODY_BYTES, 12000);
    assert.equal(MIN_TOKEN_LENGTH, 32);
  });
});


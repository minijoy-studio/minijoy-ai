/**
 * Security regression tests for worker.js (Cloudflare Worker).
 *
 * These tests encode the security contract MINIJOY AI must meet. They are
 * expected to FAIL against the current worker.js and to pass once the
 * corresponding fixes land. See SECURITY_REVIEW.md for the findings.
 *
 * Contract:
 *   - CORS is fail-closed. Only origins listed in ALLOWED_ORIGINS (or
 *     CORS_ALLOWED_ORIGINS) receive access-control-allow-origin, and the
 *     value is the exact origin plus Vary: Origin. Never "*".
 *   - /api/* is rate limited per client (CF-Connecting-IP / X-Forwarded-For).
 *     RATE_LIMIT_MAX and RATE_LIMIT_WINDOW_MS configure the window. A 429
 *     response includes Retry-After.
 *   - JSON request bodies over the limit are rejected with 413 before any
 *     provider call.
 *   - imageUrl must be a public HTTPS URL: no loopback, private, link-local,
 *     metadata hostnames, integer/hex IP encodings, or embedded credentials.
 *   - statusUrl/responseUrl supplied by the client must stay bound to the
 *     selected model endpoint; mismatched fal paths must not be used.
 *   - Provider error details are not echoed verbatim (they can contain
 *     credentials or internal identifiers).
 */
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

const SECRET = "test-secret-0123456789abcdef0123456789";
const KEY = "test-fal-key";
const ID = "12345678-1234-4234-8234-123456789abc";
const MODEL = "fal-ai/pixverse/v6/text-to-video";
const STATUS_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}/status`;
const RESPONSE_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}`;
const ALLOWED_ORIGIN = "https://minijoy.example";
const EVIL_ORIGIN = "https://evil.example";

let ipCounter = 0;
function clientIp() {
  ipCounter += 1;
  return `198.51.100.${ipCounter}`;
}

function env(overrides = {}) {
  return {
    MINIJOY_API_SECRET: SECRET,
    FAL_API_KEY: KEY,
    ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    CORS_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    MINIJOY_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    RATE_LIMIT_MAX: "10",
    RATE_LIMIT_WINDOW_MS: "60000",
    ...overrides,
  };
}

function request(path, {
  method = "GET",
  body,
  secret = SECRET,
  origin,
  headers = {},
  ip = clientIp(),
} = {}) {
  const h = new Headers(headers);
  if (secret) h.set("x-minijoy-secret", secret);
  if (origin) h.set("origin", origin);
  if (body !== undefined) h.set("content-type", "application/json");
  h.set("cf-connecting-ip", ip);
  h.set("x-forwarded-for", ip);
  return new Request(`https://minijoy.test${path}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function falAccepted() {
  return Response.json({
    request_id: ID,
    status: "IN_QUEUE",
    status_url: STATUS_URL,
    response_url: RESPONSE_URL,
  });
}

async function withFetch(stub, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

function preflight(origin, extra = {}) {
  return request("/api/generate", {
    method: "OPTIONS",
    secret: null,
    origin,
    headers: {
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type, x-minijoy-secret",
      ...extra,
    },
  });
}

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------

test("CORS: preflight from a non-allowlisted origin is not granted", async () => {
  const response = await worker.fetch(preflight(EVIL_ORIGIN), env());
  const allowOrigin = response.headers.get("access-control-allow-origin");
  assert.notEqual(allowOrigin, "*", "wildcard CORS lets any site spend MINIJOY's fal.ai quota");
  assert.notEqual(allowOrigin, EVIL_ORIGIN, "a non-allowlisted origin must not be echoed back");
});

test("CORS: allowlisted origin receives its exact origin and Vary: Origin", async () => {
  const response = await worker.fetch(preflight(ALLOWED_ORIGIN), env());
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
  assert.match(response.headers.get("vary") || "", /origin/i);
  assert.match(
    response.headers.get("access-control-allow-headers") || "",
    /x-minijoy-secret/i,
  );
});

test("CORS: API response echoes the allowlisted origin instead of wildcard", async () => {
  await withFetch(async () => falAccepted(), async () => {
    const response = await worker.fetch(request("/api/generate", {
      method: "POST",
      origin: ALLOWED_ORIGIN,
      body: { prompt: "A friendly cartoon bear" },
    }), env());
    assert.equal(response.status, 202);
    assert.equal(response.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
    assert.match(response.headers.get("vary") || "", /origin/i);
  });
});

test("CORS: no wildcard is emitted when the allowlist is unset", async () => {
  const unset = env();
  delete unset.ALLOWED_ORIGINS;
  delete unset.CORS_ALLOWED_ORIGINS;
  const response = await worker.fetch(request("/health", {
    origin: EVIL_ORIGIN,
    secret: null,
  }), unset);
  const allowOrigin = response.headers.get("access-control-allow-origin");
  assert.notEqual(allowOrigin, "*", "an unset CORS allowlist must fail closed, not open");
  assert.notEqual(allowOrigin, EVIL_ORIGIN);
});

// ---------------------------------------------------------------------------
// Rate limits
// ---------------------------------------------------------------------------

test("rate limit: generate burst from one client is throttled with Retry-After", async () => {
  await withFetch(async () => falAccepted(), async () => {
    const shared = env();
    const ip = "203.0.113.77";
    const statuses = [];
    let retryAfter = null;
    for (let i = 0; i < 40; i += 1) {
      const response = await worker.fetch(request("/api/generate", {
        method: "POST",
        body: { prompt: "A friendly cartoon bear" },
        ip,
      }), shared);
      statuses.push(response.status);
      if (response.status === 429) retryAfter = response.headers.get("retry-after");
    }
    assert.ok(
      statuses.includes(429),
      `expected a 429 within 40 requests from one client, got ${JSON.stringify(statuses)}`,
    );
    assert.ok(retryAfter, "a 429 must include Retry-After");
  });
});

test("rate limit: status polling is throttled per client", async () => {
  await withFetch(
    async () => Response.json({ status: "IN_QUEUE", request_id: ID }),
    async () => {
      const shared = env();
      const ip = "203.0.113.78";
      let limited = false;
      for (let i = 0; i < 120; i += 1) {
        const path = `/api/status/${ID}?model=${encodeURIComponent(MODEL)}` +
          `&statusUrl=${encodeURIComponent(STATUS_URL)}`;
        const response = await worker.fetch(request(path, { ip }), shared);
        if (response.status === 429) {
          limited = true;
          break;
        }
      }
      assert.ok(limited, "status polling must be rate limited to protect the fal.ai quota");
    },
  );
});

// ---------------------------------------------------------------------------
// Request body limits
// ---------------------------------------------------------------------------

test("request size: oversized JSON bodies are rejected with 413", async () => {
  let upstreamCalls = 0;
  await withFetch(async () => {
    upstreamCalls += 1;
    return falAccepted();
  }, async () => {
    const response = await worker.fetch(request("/api/generate", {
      method: "POST",
      body: { prompt: "A friendly cartoon bear", padding: "x".repeat(512 * 1024) },
    }), env());
    assert.equal(response.status, 413, "oversized bodies must be rejected before parsing");
    assert.equal(upstreamCalls, 0, "oversized bodies must never reach fal.ai");
  });
});

// ---------------------------------------------------------------------------
// SSRF surface: imageUrl handed to the provider
// ---------------------------------------------------------------------------

const BLOCKED_IMAGE_URLS = [
  "https://127.0.0.1/a.png",
  "https://localhost/a.png",
  "https://169.254.169.254/latest/meta-data/",
  "https://10.0.0.5/a.png",
  "https://172.16.0.1/a.png",
  "https://192.168.1.10/a.png",
  "https://[::1]/a.png",
  "https://metadata.google.internal/x.png",
  "https://2130706433/x.png",
  "https://0x7f000001/x.png",
  "https://127.1/x.png",
  "https://user:pass@example.com/x.png",
];

test("SSRF: image-to-video rejects private, loopback, metadata and credential URLs", async () => {
  for (const imageUrl of BLOCKED_IMAGE_URLS) {
    let upstreamCalls = 0;
    const response = await withFetch(async () => {
      upstreamCalls += 1;
      return falAccepted();
    }, () => worker.fetch(request("/api/generate", {
      method: "POST",
      body: { mode: "image-to-video", prompt: "A friendly cartoon bear", imageUrl },
    }), env()));
    assert.equal(response.status, 400, `${imageUrl} must be rejected`);
    assert.equal(upstreamCalls, 0, `${imageUrl} must not be handed to fal.ai`);
  }
});

test("SSRF: a public HTTPS image URL is still accepted", async () => {
  await withFetch(async () => falAccepted(), async () => {
    const response = await worker.fetch(request("/api/generate", {
      method: "POST",
      body: {
        mode: "image-to-video",
        prompt: "A friendly cartoon bear",
        imageUrl: "https://cdn.example.com/bear.png",
      },
    }), env());
    assert.equal(response.status, 202);
  });
});

test("SSRF: status URL must stay bound to the selected model endpoint", async () => {
  const mismatched = `https://queue.fal.run/fal-ai/flux/requests/${ID}/status`;
  const canonical = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}/status`;
  let calledUrl = null;
  await withFetch(async (url) => {
    calledUrl = String(url);
    return Response.json({ status: "IN_QUEUE", request_id: ID });
  }, async () => {
    const path = `/api/status/${ID}?model=${encodeURIComponent(MODEL)}` +
      `&statusUrl=${encodeURIComponent(mismatched)}`;
    const response = await worker.fetch(request(path), env());
    if (response.status === 200) {
      assert.notEqual(
        calledUrl,
        mismatched,
        "worker used MINIJOY's fal.ai key against an unrelated model endpoint",
      );
      assert.equal(calledUrl, canonical);
    } else {
      assert.equal(response.status, 400);
    }
  });
});

// ---------------------------------------------------------------------------
// Error hygiene
// ---------------------------------------------------------------------------

test("errors: provider details are not echoed verbatim", async () => {
  await withFetch(
    async () => Response.json({ detail: `invalid key: Key ${KEY}` }, { status: 400 }),
    async () => {
      const response = await worker.fetch(request("/api/generate", {
        method: "POST",
        body: { prompt: "A friendly cartoon bear" },
      }), env());
      const text = await response.text();
      assert.equal(response.status, 400);
      assert.ok(
        !text.includes(KEY),
        `response leaked the configured fal.ai key: ${text}`,
      );
    },
  );
});

// ---------------------------------------------------------------------------
// Guards: behavior that must keep working
// ---------------------------------------------------------------------------

test("guard: health stays public and secret-free", async () => {
  const response = await worker.fetch(request("/health", { secret: null }), env());
  assert.equal(response.status, 200);
});

test("guard: /api routes still reject a missing or wrong secret", async () => {
  const missing = await worker.fetch(request("/api/generate", {
    method: "POST",
    body: { prompt: "A friendly cartoon bear" },
    secret: null,
  }), env());
  const wrong = await worker.fetch(request("/api/generate", {
    method: "POST",
    body: { prompt: "A friendly cartoon bear" },
    secret: "not-the-secret",
  }), env());
  assert.equal(missing.status, 401);
  assert.equal(wrong.status, 401);
});

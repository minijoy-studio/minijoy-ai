import test from "node:test";
import assert from "node:assert/strict";
import { createIntakeServer, createRateLimiter, MAX_BODY_BYTES } from "../src/http.js";
import { ServiceRequestService } from "../src/service.js";
import { createMemoryStore } from "../src/store.js";

const NOW = new Date("2026-12-01T09:00:00.000Z");
const ID = "8f1d6c8e-4f0b-4c2a-9a4e-2b6f1c3d5e7a";
const BASE_URL = "http://127.0.0.1";

function payload(overrides = {}) {
  return {
    serviceCategory: "plumbing",
    description: "The bathroom sink leaks under the pipe and the cabinet is getting wet.",
    location: {
      city: "Bishkek",
      district: "Chui avenue, 4th microdistrict",
      addressLine: "12 Chui avenue, apartment 5",
    },
    preferredTime: { startAt: "2026-12-02T10:00:00+06:00", flexibility: "morning" },
    ...overrides,
  };
}

function fixedService() {
  return new ServiceRequestService({
    store: createMemoryStore(),
    now: () => NOW,
    idFactory: () => ID,
  });
}

async function withServer(options, run) {
  const server = createIntakeServer({
    service: fixedService(),
    logger: { error() {} },
    ...options,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `${BASE_URL}:${server.address().port}`;
  try {
    return await run(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function postJson(base, body, headers = {}) {
  return fetch(`${base}/api/service-requests`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("GET /health reports service status with hardening headers", async () => {
  await withServer({}, async (base) => {
    const response = await fetch(`${base}/health`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(await response.json(), {
      ok: true,
      service: "FLIXO MASTER API",
      version: "0.1.0",
      status: "ok",
    });
  });
});

test("GET /api/service-categories lists categories and pilot cities", async () => {
  await withServer({}, async (base) => {
    const response = await fetch(`${base}/api/service-categories`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.categories.length, 8);
    assert.equal(body.categories[0].id, "plumbing");
    assert.deepEqual(body.cities.map((city) => city.id), ["bishkek", "kara-balta", "tokmok"]);
  });
});

test("POST /api/service-requests creates a request that can be read back", async () => {
  await withServer({}, async (base) => {
    const created = await postJson(base, payload());
    assert.equal(created.status, 201);
    assert.equal(created.headers.get("location"), `/api/service-requests/${ID}`);

    const body = await created.json();
    assert.equal(body.request.id, ID);
    assert.equal(body.request.status, "submitted");
    assert.equal(body.request.serviceCategory, "plumbing");
    assert.deepEqual(body.request.location, {
      city: "bishkek",
      district: "Chui avenue, 4th microdistrict",
    });
    assert.equal(body.request.preferredTime.startAt, "2026-12-02T04:00:00.000Z");
    assert.deepEqual(body.safety, { emergency: false, reasons: [], advisory: null });

    const raw = JSON.stringify(body);
    assert.ok(!raw.includes("12 Chui avenue"), "public response leaked the exact address");

    const fetched = await fetch(`${base}${created.headers.get("location")}`);
    assert.equal(fetched.status, 200);
    assert.deepEqual((await fetched.json()).request, body.request);
  });
});

test("POST /api/service-requests returns an emergency advisory for dangerous reports", async () => {
  await withServer({}, async (base) => {
    const response = await postJson(
      base,
      payload({ description: "I can smell gas in the hallway and it is getting stronger." }),
    );
    assert.equal(response.status, 201);
    const { safety } = await response.json();
    assert.equal(safety.emergency, true);
    assert.deepEqual(safety.reasons, ["gas"]);
    assert.match(safety.advisory, /emergency service/);
  });
});

test("POST /api/service-requests rejects invalid input with field details", async () => {
  await withServer({}, async (base) => {
    const response = await postJson(base, {
      serviceCategory: "roofing",
      description: "short",
      location: { city: "Almaty", district: "Center" },
      preferredTime: { startAt: "2026-12-02T10:00:00" },
    });
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.equal(body.error.code, "VALIDATION_ERROR");
    const fields = Object.fromEntries(body.error.fields.map((field) => [field.field, field.code]));
    assert.equal(fields.serviceCategory, "unknown_category");
    assert.equal(fields.description, "too_short");
    assert.equal(fields["location.city"], "unsupported_city");
    assert.equal(fields["preferredTime.startAt"], "invalid_datetime");
    assert.ok(!JSON.stringify(body).includes("    at "), "error response leaked a stack trace");
  });
});

test("POST /api/service-requests requires JSON and a sane body size", async () => {
  await withServer({}, async (base) => {
    const wrongType = await fetch(`${base}/api/service-requests`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify(payload()),
    });
    assert.equal(wrongType.status, 415);
    assert.equal((await wrongType.json()).error.code, "UNSUPPORTED_MEDIA_TYPE");

    const brokenJson = await postJson(base, '{"serviceCategory":');
    assert.equal(brokenJson.status, 400);
    assert.equal((await brokenJson.json()).error.code, "INVALID_JSON");

    const huge = await postJson(base, { description: "a".repeat(MAX_BODY_BYTES + 1024) });
    assert.equal(huge.status, 413);
    assert.equal((await huge.json()).error.code, "PAYLOAD_TOO_LARGE");
  });
});

test("GET /api/service-requests/:id validates and resolves ids", async () => {
  await withServer({}, async (base) => {
    const invalid = await fetch(`${base}/api/service-requests/not-a-uuid`);
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.code, "INVALID_REQUEST_ID");

    const missing = await fetch(
      `${base}/api/service-requests/0f1d6c8e-4f0b-4c2a-9a4e-2b6f1c3d5e7a`,
    );
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, "NOT_FOUND");

    const malformed = await fetch(`${base}/api/service-requests/%E0%A4%A`);
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error.code, "INVALID_REQUEST_ID");

    const unknownRoute = await fetch(`${base}/api/unknown`);
    assert.equal(unknownRoute.status, 404);
  });
});

test("unsupported methods return 405 with an Allow header", async () => {
  await withServer({}, async (base) => {
    const list = await fetch(`${base}/api/service-requests`);
    assert.equal(list.status, 405);
    assert.equal(list.headers.get("allow"), "POST");

    const health = await fetch(`${base}/health`, { method: "DELETE" });
    assert.equal(health.status, 405);
    assert.equal(health.headers.get("allow"), "GET");
  });
});

test("rate limiting returns 429 with Retry-After", async () => {
  const rateLimiter = createRateLimiter({ limit: 2, windowMs: 60_000, now: () => 1_000 });
  await withServer({ rateLimiter }, async (base) => {
    assert.equal((await fetch(`${base}/api/service-categories`)).status, 200);
    assert.equal((await fetch(`${base}/api/service-categories`)).status, 200);

    const limited = await fetch(`${base}/api/service-categories`);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "60");
    assert.equal((await limited.json()).error.code, "RATE_LIMITED");

    assert.equal((await fetch(`${base}/health`)).status, 200);
  });
});

test("CORS headers are limited to configured origins", async () => {
  const allowedOrigins = ["https://app.flixo.kg"];
  await withServer({ allowedOrigins }, async (base) => {
    const preflight = await fetch(`${base}/api/service-requests`, {
      method: "OPTIONS",
      headers: { origin: "https://app.flixo.kg", "access-control-request-method": "POST" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://app.flixo.kg");

    const allowed = await postJson(base, payload(), { origin: "https://app.flixo.kg" });
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://app.flixo.kg");

    const blocked = await postJson(base, payload(), { origin: "https://evil.example" });
    assert.equal(blocked.headers.get("access-control-allow-origin"), null);
  });
});

test("CORS is closed by default", async () => {
  await withServer({}, async (base) => {
    const response = await fetch(`${base}/health`, {
      headers: { origin: "https://app.flixo.kg" },
    });
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  });
});

test("unexpected failures return a generic 500 without internal details", async () => {
  const captured = [];
  // Failure injection: a real database outage cannot be produced in a unit test,
  // so the service boundary is stubbed to throw.
  const failingService = {
    createRequest() {
      throw new Error("connection string postgres://user:secret@db/flixo failed");
    },
    getRequest() {
      return null;
    },
  };

  await withServer(
    { service: failingService, logger: { error: (...args) => captured.push(args) } },
    async (base) => {
      const response = await postJson(base, payload());
      assert.equal(response.status, 500);
      const body = await response.json();
      assert.deepEqual(body, {
        error: { code: "INTERNAL_ERROR", message: "Unexpected server error." },
      });
      assert.ok(!JSON.stringify(body).includes("postgres://"));
      assert.equal(captured.length, 1);
    },
  );
});

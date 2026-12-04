import test from "node:test";
import assert from "node:assert/strict";
import {
  createIntakeServer,
  createRateLimiter,
  MAX_BODY_BYTES,
  SERVICE_VERSION,
} from "../src/http.js";
import { ServiceRequestService } from "../src/service.js";
import { createMemoryStore } from "../src/store.js";

const NOW = new Date("2026-12-01T09:00:00.000Z");
const ID = "8f1d6c8e-4f0b-4c2a-9a4e-2b6f1c3d5e7a";
const TOKEN = "test-access-token-0123456789abcdef";
const BASE_URL = "http://127.0.0.1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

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

function fixedService(store = createMemoryStore()) {
  return new ServiceRequestService({
    store,
    now: () => NOW,
    idFactory: () => ID,
    tokenFactory: () => TOKEN,
  });
}

async function withServer(options, run) {
  const store = options.store ?? createMemoryStore();
  const service = options.service ?? fixedService(store);
  const server = createIntakeServer({
    service,
    logger: { error() {} },
    ...options,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `${BASE_URL}:${server.address().port}`;
  try {
    return await run(base, { service, store });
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

function getRequest(base, id = ID, token = TOKEN) {
  return fetch(`${base}/api/service-requests/${id}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

function cancelRequest(base, id = ID, token = TOKEN) {
  return fetch(`${base}/api/service-requests/${id}/cancel`, {
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

test("GET /health reports service status with hardening headers", async () => {
  await withServer({}, async (base) => {
    const response = await fetch(`${base}/health`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.match(response.headers.get("x-request-id"), UUID);
    assert.deepEqual(await response.json(), {
      ok: true,
      service: "FLIXO MASTER API",
      version: SERVICE_VERSION,
      status: "ok",
    });
  });
});

test("GET /health/ready reports storage readiness without a rate limit", async () => {
  await withServer({}, async (base) => {
    const empty = await fetch(`${base}/health/ready`);
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { ok: true, status: "ready", records: 0 });

    await postJson(base, payload());
    const withRecord = await fetch(`${base}/health/ready`);
    assert.equal((await withRecord.json()).records, 1);
  });
});

test("GET /health/ready returns 503 when storage fails", async () => {
  const captured = [];
  const failingService = {
    countRequests() {
      throw new Error("disk gone");
    },
  };
  await withServer(
    { service: failingService, logger: { error: (...args) => captured.push(args) } },
    async (base) => {
      const response = await fetch(`${base}/health/ready`);
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), {
        ok: false,
        status: "not_ready",
        error: { code: "NOT_READY", message: "Storage is unavailable." },
      });
      assert.equal(captured.length, 1);
    },
  );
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

test("POST /api/service-requests creates a request and returns a one-time access token", async () => {
  await withServer({}, async (base) => {
    const created = await postJson(base, payload());
    assert.equal(created.status, 201);
    assert.equal(created.headers.get("location"), `/api/service-requests/${ID}`);

    const body = await created.json();
    assert.equal(body.accessToken, TOKEN);
    assert.equal(body.request.id, ID);
    assert.equal(body.request.status, "submitted");
    assert.deepEqual(body.request.location, {
      city: "bishkek",
      district: "Chui avenue, 4th microdistrict",
    });
    assert.equal(body.request.preferredTime.startAt, "2026-12-02T04:00:00.000Z");
    assert.deepEqual(body.safety, { emergency: false, reasons: [], advisory: null });
    assert.ok(
      !JSON.stringify(body).includes("12 Chui avenue"),
      "public response leaked the exact address",
    );

    const fetched = await getRequest(base);
    assert.equal(fetched.status, 200);
    const fetchedBody = await fetched.json();
    assert.deepEqual(fetchedBody.request, body.request);
    assert.equal(fetchedBody.accessToken, undefined);
  });
});

test("reading a request requires the matching bearer token", async () => {
  await withServer({}, async (base) => {
    await postJson(base, payload());

    const anonymous = await getRequest(base, ID, null);
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.headers.get("www-authenticate"), /^Bearer/);
    assert.equal((await anonymous.json()).error.code, "UNAUTHORIZED");

    const bareHeader = await fetch(`${base}/api/service-requests/${ID}`, {
      headers: { authorization: TOKEN },
    });
    assert.equal(bareHeader.status, 401);

    const wrongToken = await getRequest(base, ID, "not-the-right-token");
    assert.equal(wrongToken.status, 404);
    assert.equal((await wrongToken.json()).error.code, "NOT_FOUND");

    const unknownId = await getRequest(base, "0f1d6c8e-4f0b-4c2a-9a4e-2b6f1c3d5e7a");
    assert.equal(unknownId.status, 404);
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

test("POST /api/service-requests/:id/cancel cancels the customer request", async () => {
  await withServer({}, async (base) => {
    await postJson(base, payload());

    const cancelled = await cancelRequest(base);
    assert.equal(cancelled.status, 200);
    const body = await cancelled.json();
    assert.equal(body.request.status, "cancelled");
    assert.equal(body.request.cancelledAt, NOW.toISOString());

    const again = await cancelRequest(base);
    assert.equal(again.status, 200);
    assert.equal((await again.json()).request.status, "cancelled");

    const fetched = await getRequest(base);
    assert.equal((await fetched.json()).request.status, "cancelled");
  });
});

test("cancellation requires a valid token and a cancellable state", async () => {
  const store = createMemoryStore();
  await withServer({ store }, async (base) => {
    await postJson(base, payload());

    assert.equal((await cancelRequest(base, ID, null)).status, 401);
    assert.equal((await cancelRequest(base, ID, "wrong-token")).status, 404);
    assert.equal(
      (await cancelRequest(base, "0f1d6c8e-4f0b-4c2a-9a4e-2b6f1c3d5e7a")).status,
      404,
    );

    store.save({ ...store.get(ID), status: "matched" });
    const conflict = await cancelRequest(base);
    assert.equal(conflict.status, 409);
    const body = await conflict.json();
    assert.equal(body.error.code, "INVALID_STATE");
    assert.match(body.error.message, /can no longer be cancelled/);
  });
});

test("GET /api/service-requests/:id validates and resolves ids", async () => {
  await withServer({}, async (base) => {
    const invalid = await getRequest(base, "not-a-uuid");
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.code, "INVALID_REQUEST_ID");

    const malformed = await getRequest(base, "%E0%A4%A");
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

    const cancelGet = await fetch(`${base}/api/service-requests/${ID}/cancel`);
    assert.equal(cancelGet.status, 405);
    assert.equal(cancelGet.headers.get("allow"), "POST");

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
    assert.equal((await fetch(`${base}/health/ready`)).status, 200);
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
    assert.match(preflight.headers.get("access-control-allow-headers"), /authorization/);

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

test("unexpected failures return a generic 500 with a request id", async () => {
  const captured = [];
  // Failure injection: a real database outage cannot be produced in a unit test,
  // so the service boundary is stubbed to throw.
  const failingService = {
    createRequest() {
      throw new Error("connection string postgres://user:secret@db/flixo failed");
    },
    getRequestWithAccess() {
      return null;
    },
    countRequests() {
      return 0;
    },
  };

  await withServer(
    { service: failingService, logger: { error: (...args) => captured.push(args) } },
    async (base) => {
      const response = await postJson(base, payload());
      assert.equal(response.status, 500);
      assert.match(response.headers.get("x-request-id"), UUID);
      const body = await response.json();
      assert.deepEqual(body, {
        error: { code: "INTERNAL_ERROR", message: "Unexpected server error." },
      });
      assert.ok(!JSON.stringify(body).includes("postgres://"));
      assert.equal(captured.length, 1);
      assert.match(captured[0][1].requestId, UUID);
    },
  );
});

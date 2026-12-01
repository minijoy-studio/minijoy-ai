import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { ApiError, sendErrorResponse } from "../errors.js";
import { sendJson } from "../http.js";
import { readJsonBody } from "../json-body.js";
import { assertValid, integer, text } from "../validation.js";

const logs = [];

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", "http://localhost");

    if (request.method === "POST" && url.pathname === "/api/items") {
      const body = await readJsonBody(request, { maxBytes: 128, requireObject: true });
      const issues = [];
      const name = text(body.name, { field: "name", max: 20 }, issues);
      const count = integer(body.count, { field: "count", min: 1, max: 10 }, issues);
      assertValid(issues);
      return sendJson(response, 201, { ok: true, item: { name, count } });
    }

    if (request.method === "GET" && url.pathname === "/api/boom") {
      throw new Error("database password=secret");
    }

    if (request.method === "GET" && url.pathname === "/api/teapot") {
      throw new ApiError("I am a teapot.", { status: 418, expose: true });
    }

    sendJson(response, 404, { ok: false, error: "Not found." });
  } catch (error) {
    sendErrorResponse(response, error, { logger: { error: value => logs.push(value) } });
  }
});

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

after(() => {
  server.closeAllConnections();
  server.close();
});

function postJson(path, body) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(5000),
  });
}

test("integration: valid request is accepted end to end", async () => {
  const response = await postJson("/api/items", JSON.stringify({ name: " bear ", count: 3 }));
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { ok: true, item: { name: "bear", count: 3 } });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("integration: validation failures return one 400 with all details", async () => {
  const response = await postJson("/api/items", JSON.stringify({ name: "   ", count: 99 }));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    ok: false,
    error: "name is required.",
    code: "validation_error",
    details: [
      { field: "name", message: "name is required." },
      { field: "count", message: "count must be 10 or less." },
    ],
  });
});

test("integration: oversized bodies are rejected with 413", async () => {
  const response = await postJson("/api/items", JSON.stringify({ name: "x".repeat(500), count: 1 }));
  assert.equal(response.status, 413);
  assert.equal(response.headers.get("connection"), "close");
  assert.deepEqual(await response.json(), {
    ok: false,
    error: "Request body is too large.",
    code: "payload_too_large",
  });
});

test("integration: wrong content type is rejected with 415", async () => {
  const response = await fetch(`${base}/api/items`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: "{}",
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 415);
  assert.equal((await response.json()).code, "unsupported_media_type");
});

test("integration: malformed JSON is rejected with 400", async () => {
  const response = await postJson("/api/items", "{oops");
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, "bad_request");
});

test("integration: unexpected errors are logged but not exposed", async () => {
  const response = await fetch(`${base}/api/boom`, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.deepEqual(body, {
    ok: false,
    error: "Internal server error.",
    code: "internal_error",
  });
  assert.doesNotMatch(JSON.stringify(body), /password|secret/);
  assert.ok(logs.some(error => /password=secret/.test(error.message)));
});

test("integration: deliberate 4xx ApiErrors keep their public message", async () => {
  const response = await fetch(`${base}/api/teapot`, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 418);
  assert.deepEqual(await response.json(), {
    ok: false,
    error: "I am a teapot.",
    code: "error",
  });
});

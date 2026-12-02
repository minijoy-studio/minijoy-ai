/**
 * Security regression tests for server.js (Node/Railway front door).
 *
 * These tests encode the security contract for the Node server that proxies
 * worker.js. They are expected to FAIL against the current server.js and to
 * pass once the corresponding fixes land. See SECURITY_REVIEW.md.
 *
 * Contract:
 *   - The server must not authenticate arbitrary public callers by injecting
 *     MINIJOY_API_SECRET into every /api request. A request with no client
 *     credential (and no trusted same-origin context) gets 401/403.
 *   - A client-supplied wrong secret must not be silently replaced.
 *   - CORS is fail-closed: only ALLOWED_ORIGINS / CORS_ALLOWED_ORIGINS get
 *     access-control-allow-origin, and never "*".
 *   - /api/* is rate limited; 429 carries Retry-After.
 *   - /videos path traversal stays blocked.
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SECRET = "test-secret-0123456789abcdef0123456789";
const KEY = "test-fal-key";
const ID = "12345678-1234-4234-8234-123456789abc";
const MODEL = "fal-ai/pixverse/v6/text-to-video";
const STATUS_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}/status`;
const RESPONSE_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}`;
const ALLOWED_ORIGIN = "https://minijoy.example";
const EVIL_ORIGIN = "https://evil.example";

let port;
let child;
let stubPath;
let output = "";

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port: assigned } = probe.address();
      probe.close(() => resolve(assigned));
    });
  });
}

function stubSource() {
  return `
const ID = ${JSON.stringify(ID)};
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.url;
  if (!url.startsWith("https://queue.fal.run/")) return realFetch(input, init);
  if (url.endsWith("/status")) return Response.json({ status: "COMPLETED", request_id: ID });
  if (url.endsWith("/requests/" + ID)) return Response.json({ video: { url: "https://cdn.example/v.mp4" } });
  return Response.json({
    request_id: ID,
    status: "IN_QUEUE",
    status_url: ${JSON.stringify(STATUS_URL)},
    response_url: ${JSON.stringify(RESPONSE_URL)},
  });
};
`;
}

async function waitForServer() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early:\n${output}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.status === 200) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`server did not start:\n${output}`);
}

before(async () => {
  port = await freePort();
  stubPath = join(tmpdir(), `minijoy-fal-stub-${process.pid}-${Date.now()}.mjs`);
  await writeFile(stubPath, stubSource(), "utf8");
  child = spawn(process.execPath, ["--import", stubPath, "server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      MINIJOY_API_SECRET: SECRET,
      FAL_API_KEY: KEY,
      ALLOWED_ORIGINS: ALLOWED_ORIGIN,
      CORS_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
      MINIJOY_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
      RATE_LIMIT_MAX: "10",
      RATE_LIMIT_WINDOW_MS: "60000",
      NODE_ENV: "test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  await waitForServer();
});

after(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise(resolve => child.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 2000))]);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  if (stubPath) await unlink(stubPath).catch(() => {});
});

async function call(path, { method = "GET", headers = {}, body } = {}) {
  const h = new Headers(headers);
  if (body !== undefined) h.set("content-type", "application/json");
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("server: unauthenticated /api/generate is rejected", async () => {
  const response = await call("/api/generate", {
    method: "POST",
    body: { prompt: "A friendly cartoon bear" },
  });
  assert.ok(
    [401, 403].includes(response.status),
    `expected 401/403 without a client credential, got ${response.status} (server injected its secret)`,
  );
});

test("server: a client-supplied wrong secret is not silently replaced", async () => {
  const response = await call("/api/generate", {
    method: "POST",
    headers: { "x-minijoy-secret": "wrong" },
    body: { prompt: "A friendly cartoon bear" },
  });
  assert.ok(
    [401, 403].includes(response.status),
    `expected 401/403 for a wrong credential, got ${response.status}`,
  );
});

test("server: unauthenticated status polling is rejected", async () => {
  const path = `/api/status/${ID}?model=${encodeURIComponent(MODEL)}`;
  const response = await call(path);
  assert.ok(
    [401, 403].includes(response.status),
    `expected 401/403 without a client credential, got ${response.status}`,
  );
});

test("server: CORS wildcard is not returned for a non-allowlisted origin", async () => {
  const response = await call("/health", { headers: { origin: EVIL_ORIGIN } });
  const allowOrigin = response.headers.get("access-control-allow-origin");
  assert.notEqual(allowOrigin, "*", "wildcard CORS exposes the API to every website");
  assert.notEqual(allowOrigin, EVIL_ORIGIN);
});

test("server: allowlisted origin receives its exact origin", async () => {
  const response = await call("/health", { headers: { origin: ALLOWED_ORIGIN } });
  assert.equal(response.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
});

test("server: preflight from a non-allowlisted origin is not granted", async () => {
  const response = await call("/api/generate", {
    method: "OPTIONS",
    headers: {
      origin: EVIL_ORIGIN,
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type, x-minijoy-secret",
    },
  });
  const allowOrigin = response.headers.get("access-control-allow-origin");
  assert.notEqual(allowOrigin, "*");
  assert.notEqual(allowOrigin, EVIL_ORIGIN);
});

test("server: authenticated burst is rate limited", async () => {
  const statuses = [];
  let retryAfter = null;
  for (let i = 0; i < 40; i += 1) {
    const response = await call("/api/generate", {
      method: "POST",
      headers: {
        "x-minijoy-secret": SECRET,
        origin: ALLOWED_ORIGIN,
      },
      body: { prompt: "A friendly cartoon bear" },
    });
    statuses.push(response.status);
    if (response.status === 429) retryAfter = response.headers.get("retry-after");
  }
  assert.ok(
    statuses.includes(429),
    `expected a 429 within 40 requests, got ${JSON.stringify(statuses)}`,
  );
  assert.ok(retryAfter, "a 429 must include Retry-After");
});

test("guard: /videos path traversal stays blocked", async () => {
  const response = await call("/videos/%2e%2e%2fserver.js");
  assert.ok(
    [403, 404].includes(response.status),
    `path traversal must not serve source files, got ${response.status}`,
  );
});

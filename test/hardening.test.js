/**
 * Hardening regression tests for the MINIJOY API.
 *
 * These cover the production fixes added on top of the auth/CORS work:
 * rate limits, request-body caps, imageUrl SSRF filtering, canonical queue
 * URL binding, provider-error hygiene, security headers, CORS env aliases,
 * and the Node front door's credential forwarding.
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../worker.js";

const SECRET = "test-secret";
const TOKEN_SECRET = "user-token-secret-0123456789abcdef";
const KEY = "test-fal-key";
const ID = "12345678-1234-4234-8234-123456789abc";
const MODEL = "fal-ai/pixverse/v6/text-to-video";
const STATUS_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}/status`;
const RESPONSE_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}`;
const ALLOWED_ORIGIN = "https://app.example";
const ROOT = fileURLToPath(new URL("..", import.meta.url));

let ipCounter = 0;
function nextIp() {
  ipCounter += 1;
  return `198.51.100.${ipCounter}`;
}

function env(overrides = {}) {
  return {
    MINIJOY_API_SECRET: SECRET,
    MINIJOY_USER_TOKEN_SECRET: TOKEN_SECRET,
    FAL_API_KEY: KEY,
    ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    RATE_LIMIT_MAX: "100",
    RATE_LIMIT_WINDOW_MS: "60000",
    ...overrides,
  };
}

function request(path, { method = "GET", body, secret = SECRET, origin, bearer, ip = nextIp() } = {}) {
  const headers = new Headers();
  if (secret) headers.set("x-minijoy-secret", secret);
  if (bearer) headers.set("authorization", `Bearer ${bearer}`);
  if (origin) headers.set("origin", origin);
  if (body !== undefined) headers.set("content-type", "application/json");
  headers.set("cf-connecting-ip", ip);
  return new Request(`https://minijoy.test${path}`, {
    method,
    headers,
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

test("rate limit returns 429 with Retry-After for one client", async () => {
  const ip = "203.0.113.200";
  const shared = env({ RATE_LIMIT_MAX: "2" });
  await withFetch(async () => falAccepted(), async () => {
    const first = await worker.fetch(request("/api/generate", {
      method: "POST", body: { prompt: "A cartoon bear" }, ip,
    }), shared);
    const second = await worker.fetch(request("/api/generate", {
      method: "POST", body: { prompt: "A cartoon bear" }, ip,
    }), shared);
    const third = await worker.fetch(request("/api/generate", {
      method: "POST", body: { prompt: "A cartoon bear" }, ip,
    }), shared);
    assert.equal(first.status, 202);
    assert.equal(second.status, 202);
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers.get("retry-after")) >= 1);
  });
});

test("oversized JSON bodies are rejected with 413 before the provider call", async () => {
  let upstreamCalls = 0;
  await withFetch(async () => {
    upstreamCalls += 1;
    return falAccepted();
  }, async () => {
    const response = await worker.fetch(request("/api/generate", {
      method: "POST",
      body: { prompt: "A cartoon bear", padding: "x".repeat(2000) },
    }), env({ MAX_BODY_BYTES: "512" }));
    assert.equal(response.status, 413);
    assert.equal(upstreamCalls, 0);
  });
});

test("imageUrl rejects private, loopback, metadata, encoded and credential URLs", async () => {
  const blocked = [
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
    "https://cdn.example.com:8443/x.png",
  ];
  for (const imageUrl of blocked) {
    let upstreamCalls = 0;
    const response = await withFetch(async () => {
      upstreamCalls += 1;
      return falAccepted();
    }, () => worker.fetch(request("/api/generate", {
      method: "POST",
      body: { mode: "image-to-video", prompt: "A cartoon bear", imageUrl },
    }), env()));
    assert.equal(response.status, 400, `${imageUrl} must be rejected`);
    assert.equal(upstreamCalls, 0, `${imageUrl} must not reach the provider`);
  }
});

test("a public HTTPS imageUrl is accepted", async () => {
  await withFetch(async () => falAccepted(), async () => {
    const response = await worker.fetch(request("/api/generate", {
      method: "POST",
      body: {
        mode: "image-to-video",
        prompt: "A cartoon bear",
        imageUrl: "https://cdn.example.com/bear.png",
      },
    }), env());
    assert.equal(response.status, 202);
  });
});

test("a mismatched queue URL is replaced by the canonical model path", async () => {
  const mismatched = `https://queue.fal.run/fal-ai/flux/requests/${ID}/status`;
  let calledUrl = null;
  await withFetch(async (url) => {
    calledUrl = String(url);
    return Response.json({ status: "IN_QUEUE", request_id: ID });
  }, async () => {
    const path = `/api/status/${ID}?model=${encodeURIComponent(MODEL)}` +
      `&statusUrl=${encodeURIComponent(mismatched)}`;
    const response = await worker.fetch(request(path), env());
    assert.equal(response.status, 200);
    assert.equal(calledUrl, STATUS_URL);
  });
});

test("provider error bodies are not echoed back", async () => {
  await withFetch(
    async () => Response.json({ detail: `invalid key: Key ${KEY}` }, { status: 400 }),
    async () => {
      const response = await worker.fetch(request("/api/generate", {
        method: "POST", body: { prompt: "A cartoon bear" },
      }), env());
      const text = await response.text();
      assert.equal(response.status, 400);
      assert.ok(!text.includes(KEY));
      assert.match(text, /provider/i);
    },
  );
});

test("JSON responses carry baseline security headers", async () => {
  const response = await worker.fetch(request("/health", { secret: null }), env());
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
});

test("CORS accepts the ALLOWED_ORIGINS and CORS_ALLOWED_ORIGINS aliases", async () => {
  const viaAllowed = await worker.fetch(request("/health", {
    secret: null, origin: ALLOWED_ORIGIN,
  }), { ALLOWED_ORIGINS: ALLOWED_ORIGIN });
  assert.equal(viaAllowed.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);

  const viaCors = await worker.fetch(request("/health", {
    secret: null, origin: ALLOWED_ORIGIN,
  }), { CORS_ALLOWED_ORIGINS: ALLOWED_ORIGIN });
  assert.equal(viaCors.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
});

test("production mode refuses a short shared secret", async () => {
  const response = await worker.fetch(request("/api/generate", {
    method: "POST", body: { prompt: "A cartoon bear" },
  }), env({ MINIJOY_ENV: "production", MINIJOY_API_SECRET: "short-secret" }));
  assert.equal(response.status, 401);
});

// ---------------------------------------------------------------------------
// Node front door (server.js)
// ---------------------------------------------------------------------------

let port;
let child;
let stubPath;
let output = "";

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const assigned = probe.address().port;
      probe.close(() => resolve(assigned));
    });
  });
}

function stubSource() {
  return `
const ID = ${JSON.stringify(ID)};
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.url;
  if (!url.startsWith("https://queue.fal.run/")) throw new Error("unexpected upstream " + url);
  return Response.json({
    request_id: ID,
    status: "IN_QUEUE",
    status_url: ${JSON.stringify(STATUS_URL)},
    response_url: ${JSON.stringify(RESPONSE_URL)},
  });
};
`;
}

function mintToken(claims) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "HS256", typ: "JWT" });
  const payload = encode(claims);
  const signature = createHmac("sha256", TOKEN_SECRET)
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${signature}`;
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
  stubPath = join(tmpdir(), `minijoy-hardening-stub-${process.pid}-${Date.now()}.mjs`);
  await writeFile(stubPath, stubSource(), "utf8");
  child = spawn(process.execPath, ["--import", stubPath, "server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "test",
      MINIJOY_API_SECRET: SECRET,
      MINIJOY_USER_TOKEN_SECRET: TOKEN_SECRET,
      FAL_API_KEY: KEY,
      ALLOWED_ORIGINS: ALLOWED_ORIGIN,
      RATE_LIMIT_MAX: "100",
      RATE_LIMIT_WINDOW_MS: "60000",
      MAX_BODY_BYTES: "1024",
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

function call(path, { method = "GET", headers = {}, body } = {}) {
  const merged = new Headers(headers);
  if (body !== undefined) merged.set("content-type", "application/json");
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: merged,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("server injects the secret only for a same-origin browser context", async () => {
  const response = await call("/api/generate", {
    method: "POST",
    headers: {
      origin: `http://127.0.0.1:${port}`,
      "sec-fetch-site": "same-origin",
    },
    body: { prompt: "A cartoon bear" },
  });
  assert.equal(response.status, 202);
});

test("server does not inject the secret for a cross-origin caller without credentials", async () => {
  const response = await call("/api/generate", {
    method: "POST",
    headers: { origin: ALLOWED_ORIGIN },
    body: { prompt: "A cartoon bear" },
  });
  assert.equal(response.status, 401);
});

test("server forwards a user JWT without needing the shared secret", async () => {
  const now = Math.floor(Date.now() / 1000);
  const bearer = mintToken({
    iss: "minijoy-ai",
    aud: "minijoy-api",
    sub: "user-42",
    iat: now,
    exp: now + 300,
    scope: "video:generate",
  });
  const response = await call("/api/generate", {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}` },
    body: { prompt: "A cartoon bear" },
  });
  assert.equal(response.status, 202);
});

test("server rejects an oversized body with 413", async () => {
  const response = await call("/api/generate", {
    method: "POST",
    headers: { "x-minijoy-secret": SECRET },
    body: { prompt: "A cartoon bear", padding: "x".repeat(2000) },
  });
  assert.equal(response.status, 413);
});

test("server adds security headers to proxied responses", async () => {
  const response = await call("/health");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
});

test("server serves media paths from videos/ and still blocks traversal", async () => {
  const missing = await call("/videos/does-not-exist.mp4");
  assert.equal(missing.status, 404);

  const traversal = await call("/videos/%2e%2e%2fserver.js");
  assert.equal(traversal.status, 403);
});

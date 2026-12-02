/**
 * Independent QA tests for the Node/Railway proxy: same-origin secret
 * injection, cross-origin rejection, security headers, and rate limiting.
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
const STATUS_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}/status`;
const RESPONSE_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}`;
const ALLOWED_ORIGIN = "https://minijoy.example";

let port;
let child;
let stubPath;
let output = "";
let ipCounter = 0;

function nextIp() {
  ipCounter += 1;
  return `198.51.100.${ipCounter}`;
}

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
  stubPath = join(tmpdir(), `minijoy-qa-stub-${process.pid}-${Date.now()}.mjs`);
  await writeFile(stubPath, stubSource(), "utf8");
  child = spawn(process.execPath, ["--import", stubPath, "server.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      MINIJOY_API_SECRET: SECRET,
      FAL_API_KEY: KEY,
      MINIJOY_ALLOWED_ORIGINS: ALLOWED_ORIGIN,
      RATE_LIMIT_MAX: "5",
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

const generateBody = { prompt: "A friendly cartoon bear" };

test("QA server: same-origin Origin gets the service secret injected", async () => {
  const response = await call("/api/generate", {
    method: "POST",
    headers: {
      origin: `http://127.0.0.1:${port}`,
      "sec-fetch-site": "same-origin",
      "cf-connecting-ip": nextIp(),
    },
    body: generateBody,
  });
  assert.equal(response.status, 202);
});

test("QA server: Sec-Fetch-Site same-origin gets the service secret injected", async () => {
  const response = await call("/api/generate", {
    method: "POST",
    headers: {
      "sec-fetch-site": "same-origin",
      "cf-connecting-ip": nextIp(),
    },
    body: generateBody,
  });
  assert.equal(response.status, 202);
});

test("QA server: a Referer alone is not sufficient for secret injection", async () => {
  const response = await call("/api/generate", {
    method: "POST",
    headers: {
      referer: `http://127.0.0.1:${port}/`,
      "cf-connecting-ip": nextIp(),
    },
    body: generateBody,
  });
  assert.equal(response.status, 401);
});

test("QA server: a cross-origin allowlisted browser origin gets no secret", async () => {
  const response = await call("/api/generate", {
    method: "POST",
    headers: {
      origin: ALLOWED_ORIGIN,
      "cf-connecting-ip": nextIp(),
    },
    body: generateBody,
  });
  assert.equal(response.status, 401);
});

test("QA server: a trusted service caller may present the secret directly", async () => {
  const response = await call("/api/generate", {
    method: "POST",
    headers: {
      "x-minijoy-secret": SECRET,
      "cf-connecting-ip": nextIp(),
    },
    body: generateBody,
  });
  assert.equal(response.status, 202);
});

test("QA server: a no-credential, no-origin caller is rejected", async () => {
  const response = await call("/api/generate", {
    method: "POST",
    headers: { "cf-connecting-ip": nextIp() },
    body: generateBody,
  });
  assert.equal(response.status, 401);
});

test("QA server: same-origin status polling works without an Origin header", async () => {
  const response = await call(
    `/api/status/${ID}?model=fal-ai%2Fpixverse%2Fv6%2Ftext-to-video`,
    {
      headers: {
        "sec-fetch-site": "same-origin",
        "cf-connecting-ip": nextIp(),
      },
    },
  );
  assert.equal(response.status, 200);
});

test("QA server: security headers are present", async () => {
  const response = await call("/health", {
    headers: { "cf-connecting-ip": nextIp() },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
});

test("QA server: the same host over https is accepted behind a TLS proxy", async () => {
  const response = await call("/api/generate", {
    method: "POST",
    headers: {
      origin: `https://127.0.0.1:${port}`,
      "x-forwarded-proto": "https",
      "sec-fetch-site": "same-origin",
      "cf-connecting-ip": nextIp(),
    },
    body: generateBody,
  });
  assert.equal(response.status, 202);
});

test("QA server: a cross-origin Origin is not overridden by a spoofed Sec-Fetch-Site", async () => {
  const response = await call("/api/generate", {
    method: "POST",
    headers: {
      origin: "https://attacker.example",
      "sec-fetch-site": "same-origin",
      "cf-connecting-ip": nextIp(),
    },
    body: generateBody,
  });
  assert.ok([401, 403].includes(response.status), `expected 401/403, got ${response.status}`);
});

test.todo("QA residual: spoofed Sec-Fetch-Site/Origin must not authenticate (blocked on real user auth)");

test("QA server: authenticated burst is rate limited with Retry-After", async () => {
  const statuses = [];
  let retryAfter = null;
  for (let i = 0; i < 10; i += 1) {
    const response = await call("/api/generate", {
      method: "POST",
      headers: {
        "x-minijoy-secret": SECRET,
        "cf-connecting-ip": "203.0.113.99",
      },
      body: generateBody,
    });
    statuses.push(response.status);
    if (response.status === 429) retryAfter = response.headers.get("retry-after");
  }
  assert.ok(statuses.includes(429), JSON.stringify(statuses));
  assert.ok(retryAfter, "429 must include Retry-After");
});

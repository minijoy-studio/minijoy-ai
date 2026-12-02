/**
 * Independent QA audit tests for worker.js edge cases not covered by A's
 * auth suite: malformed bodies, service-secret length, JWT header/scope
 * variants, queue-URL port binding, and upstream error sanitization.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker from "../worker.js";

const SECRET = "service-secret-0123456789abcdef0123456789";
const USER_SECRET = "user-token-secret-0123456789abcdef0123456789";
const KEY = "fal-key";
const ID = "12345678-1234-4234-8234-123456789abc";
const MODEL = "fal-ai/pixverse/v6/text-to-video";
const STATUS_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}/status`;
const RESPONSE_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}`;
const ALLOWED = "https://minijoy.example";

let ipCounter = 0;
function clientIp() { ipCounter += 1; return `198.51.100.${ipCounter}`; }

function env(overrides = {}) {
  return {
    MINIJOY_API_SECRET: SECRET,
    MINIJOY_USER_TOKEN_SECRET: USER_SECRET,
    MINIJOY_ALLOWED_ORIGINS: ALLOWED,
    FAL_API_KEY: KEY,
    RATE_LIMIT_MAX: "10000",
    RATE_LIMIT_WINDOW_MS: "60000",
    ...overrides,
  };
}

function base64url(value) { return Buffer.from(value).toString("base64url"); }

function token(claims, header = { alg: "HS256", typ: "JWT" }) {
  const h = base64url(JSON.stringify(header));
  const p = base64url(JSON.stringify(claims));
  const sig = createHmac("sha256", USER_SECRET).update(`${h}.${p}`).digest("base64url");
  return `${h}.${p}.${sig}`;
}

function claims(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: "minijoy-ai", aud: "minijoy-api", sub: "user-1",
    iat: now, exp: now + 300, scope: "video:generate video:read",
    ...overrides,
  };
}

function request(path, { method = "GET", body, auth, secret, origin, ip = clientIp() } = {}) {
  const headers = new Headers();
  if (secret) headers.set("x-minijoy-secret", secret);
  if (auth) headers.set("authorization", `Bearer ${auth}`);
  if (origin) headers.set("origin", origin);
  if (body !== undefined) headers.set("content-type", "application/json");
  headers.set("cf-connecting-ip", ip);
  headers.set("x-forwarded-for", ip);
  return new Request(`https://minijoy.test${path}`, {
    method, headers,
    body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)),
  });
}

function falOk() {
  return Response.json({
    request_id: ID, status: "IN_QUEUE",
    status_url: STATUS_URL, response_url: RESPONSE_URL,
  });
}

async function withFetch(stub, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try { return await fn(); } finally { globalThis.fetch = original; }
}

const GEN = "/api/generate";
const STATUS = `/api/status/${ID}?model=${encodeURIComponent(MODEL)}`;
const RESULT = `/api/result/${ID}?model=${encodeURIComponent(MODEL)}`;

test("QA: a JSON null body is rejected with 400, not an unhandled crash", async () => {
  const response = await worker.fetch(request(GEN, { method: "POST", secret: SECRET, body: "null" }), env());
  assert.equal(response.status, 400);
});

test("QA: a JSON array body is rejected with 400", async () => {
  const response = await worker.fetch(request(GEN, { method: "POST", secret: SECRET, body: "[]" }), env());
  assert.equal(response.status, 400);
});

test("QA: a service secret shorter than 32 characters is refused", async () => {
  const short = "short-secret";
  const response = await worker.fetch(request(GEN, {
    method: "POST", secret: short, body: { prompt: "bear" },
  }), env({ MINIJOY_API_SECRET: short, MINIJOY_ENV: "production" }));
  assert.equal(response.status, 401);
});

test("QA: lowercase JWT typ is accepted", async () => {
  await withFetch(async () => falOk(), async () => {
    const response = await worker.fetch(request(STATUS, {
      auth: token(claims(), { alg: "HS256", typ: "jwt" }),
    }), env());
    assert.equal(response.status, 200);
  });
});

test("QA: array scope claim is accepted", async () => {
  await withFetch(async () => falOk(), async () => {
    const response = await worker.fetch(request(STATUS, {
      auth: token(claims({ scope: ["video:read"] })),
    }), env());
    assert.equal(response.status, 200);
  });
});

test("QA: queue URL with a non-default port falls back to the canonical URL", async () => {
  const portUrl = `https://queue.fal.run:444/fal-ai/pixverse/requests/${ID}/status`;
  let called = null;
  await withFetch(async (url) => {
    called = String(url);
    return Response.json({ status: "IN_QUEUE", request_id: ID });
  }, async () => {
    const response = await worker.fetch(request(
      `/api/status/${ID}?model=${encodeURIComponent(MODEL)}&statusUrl=${encodeURIComponent(portUrl)}`,
      { secret: SECRET },
    ), env());
    assert.equal(response.status, 200);
    assert.equal(called, STATUS_URL);
    assert.notEqual(called, portUrl);
  });
});

test("QA: upstream status errors are sanitized", async () => {
  await withFetch(async () => Response.json({ detail: `leaked ${KEY}` }, { status: 400 }), async () => {
    const response = await worker.fetch(request(
      `/api/status/${ID}?model=${encodeURIComponent(MODEL)}&statusUrl=${encodeURIComponent(STATUS_URL)}`,
      { secret: SECRET },
    ), env());
    const text = await response.text();
    assert.equal(response.status, 400);
    assert.equal(text.includes(KEY), false, text);
    assert.match(text, /provider/i);
  });
});

test("QA: upstream result errors are sanitized", async () => {
  await withFetch(async () => Response.json({ detail: `leaked ${KEY}` }, { status: 500 }), async () => {
    const response = await worker.fetch(request(
      `/api/result/${ID}?model=${encodeURIComponent(MODEL)}&responseUrl=${encodeURIComponent(RESPONSE_URL)}`,
      { secret: SECRET },
    ), env());
    const text = await response.text();
    assert.equal(response.status, 500);
    assert.equal(text.includes(KEY), false, text);
    assert.match(text, /provider/i);
  });
});

const BLOCKED_IMAGE_URLS = [
  "https://0177.0.0.1/a.png",
  "https://[::ffff:127.0.0.1]/a.png",
  "https://example.com:8443/a.png",
  "https://127.0.0.1.nip.io/a.png",
];

test("QA: imageUrl rejects octal, IPv4-mapped, non-443 and rebinding hosts", async () => {
  for (const imageUrl of BLOCKED_IMAGE_URLS) {
    let called = false;
    const response = await withFetch(async () => { called = true; return falOk(); },
      () => worker.fetch(request(GEN, {
        method: "POST", secret: SECRET,
        body: { mode: "image-to-video", prompt: "bear", imageUrl },
      }), env()));
    assert.equal(response.status, 400, imageUrl);
    assert.equal(called, false, imageUrl);
  }
});

test("QA: a public HTTPS image URL with default port is accepted", async () => {
  await withFetch(async () => falOk(), async () => {
    const response = await worker.fetch(request(GEN, {
      method: "POST", secret: SECRET,
      body: { mode: "image-to-video", prompt: "bear", imageUrl: "https://cdn.example.com/a.png" },
    }), env());
    assert.equal(response.status, 202);
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import { symlink, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createStudioServer } from "../src/app.js";
import { config as defaultConfig } from "../src/config.js";
import {
  MAX_ERROR_LENGTH,
  assertSafeBinding,
  clientKey,
  createRateLimiter,
  isLoopbackHost,
  safeErrorMessage,
  timingSafeEqualString
} from "../src/security.js";

const BRIEF = {
  title: "The Last Signal",
  premise: "A radio operator hears a voice from a town that no longer exists.",
  genre: "Detective & Mystery",
  durationMinutes: 5,
  sceneSeconds: 15
};

const TOKEN = "test-studio-token";

async function withStudio(run, overrides = {}) {
  const server = createStudioServer({ config: { ...defaultConfig, ...overrides } });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

function postJson(base, path, body, headers = {}) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
}

test("API routes require a bearer token when STUDIO_API_TOKEN is configured", async () => {
  await withStudio(async base => {
    const missing = await fetch(`${base}/api/studio/capabilities`);
    assert.equal(missing.status, 401);
    assert.match(missing.headers.get("www-authenticate"), /Bearer/);

    const wrong = await fetch(`${base}/api/studio/capabilities`, {
      headers: { authorization: "Bearer wrong-token" }
    });
    assert.equal(wrong.status, 401);

    const valid = await fetch(`${base}/api/studio/capabilities`, {
      headers: { authorization: `Bearer ${TOKEN}` }
    });
    assert.equal(valid.status, 200);

    const lowerCaseScheme = await fetch(`${base}/api/studio/capabilities`, {
      headers: { authorization: `bearer ${TOKEN}` }
    });
    assert.equal(lowerCaseScheme.status, 200, "auth scheme is case-insensitive");

    const wrongScheme = await fetch(`${base}/api/studio/capabilities`, {
      headers: { authorization: `Basic ${TOKEN}` }
    });
    assert.equal(wrongScheme.status, 401);

    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200, "health must stay public for probes");
  }, { apiToken: TOKEN });
});

test("authenticated plan creation succeeds and unauthenticated creation is rejected", async () => {
  await withStudio(async base => {
    const denied = await postJson(base, "/api/studio/plans", BRIEF);
    assert.equal(denied.status, 401);

    const created = await postJson(base, "/api/studio/plans", BRIEF, {
      authorization: `Bearer ${TOKEN}`
    });
    assert.equal(created.status, 201);
    assert.equal((await created.json()).plan.totalSeconds, 300);
  }, { apiToken: TOKEN });
});

test("API rate limit returns 429 with Retry-After and leaves health exempt", async () => {
  await withStudio(async base => {
    assert.equal((await fetch(`${base}/api/studio/capabilities`)).status, 200);
    assert.equal((await fetch(`${base}/api/studio/capabilities`)).status, 200);

    const limited = await fetch(`${base}/api/studio/capabilities`);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) >= 1);
    assert.equal(limited.headers.get("x-ratelimit-remaining"), "0");
    assert.equal((await limited.json()).error, "Too many requests.");

    assert.equal((await fetch(`${base}/health`)).status, 200);
  }, { rateLimitMax: 2, rateLimitWindowMs: 60_000 });
});

test("POST bodies must be JSON to block simple cross-site form posts", async () => {
  await withStudio(async base => {
    const formPost = await fetch(`${base}/api/studio/plans`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify(BRIEF)
    });
    assert.equal(formPost.status, 415);
    assert.match((await formPost.json()).error, /Content-Type/);

    const jsonPost = await postJson(base, "/api/studio/plans", BRIEF);
    assert.equal(jsonPost.status, 201);
  });
});

test("security headers are present on API and UI responses", async () => {
  await withStudio(async base => {
    const api = await fetch(`${base}/health`);
    assert.equal(api.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.equal(api.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.match(api.headers.get("permissions-policy"), /camera=\(\)/);

    const ui = await fetch(`${base}/`);
    assert.match(ui.headers.get("content-security-policy"), /object-src 'none'/);
    assert.match(ui.headers.get("content-security-policy"), /script-src-attr 'none'/);
    assert.equal(ui.headers.get("cross-origin-opener-policy"), "same-origin");
  });
});

test("static serving refuses symlinks that escape public/", async () => {
  const linkPath = fileURLToPath(new URL("../public/security-leak-test.txt", import.meta.url));
  const targetPath = fileURLToPath(new URL("../package.json", import.meta.url));

  await unlink(linkPath).catch(() => {});
  await symlink(targetPath, linkPath);

  try {
    await withStudio(async base => {
      const response = await fetch(`${base}/security-leak-test.txt`);
      assert.equal(response.status, 404);
      assert.equal((await response.json()).ok, false);

      assert.equal((await fetch(`${base}/styles.css`)).status, 200);
    });
  } finally {
    await unlink(linkPath).catch(() => {});
  }
});

test("binding guard refuses non-loopback hosts without an API token", () => {
  assert.equal(isLoopbackHost("127.0.0.1"), true);
  assert.equal(isLoopbackHost("::1"), true);
  assert.equal(isLoopbackHost("localhost"), true);
  assert.equal(isLoopbackHost("0.0.0.0"), false);

  assert.throws(
    () => assertSafeBinding({ host: "0.0.0.0", apiToken: "" }),
    /STUDIO_API_TOKEN/
  );
  assert.doesNotThrow(() => assertSafeBinding({ host: "0.0.0.0", apiToken: TOKEN }));
  assert.throws(
    () => createStudioServer({ config: { ...defaultConfig, host: "0.0.0.0", apiToken: "" } }),
    /STUDIO_API_TOKEN/
  );
});

test("token comparison is constant-time-safe for equal and different values", () => {
  assert.equal(timingSafeEqualString(TOKEN, TOKEN), true);
  assert.equal(timingSafeEqualString(TOKEN, "test-studio-tokeN"), false);
  assert.equal(timingSafeEqualString("short", "a-much-longer-value"), false);
});

test("public error messages are capped and stripped of control characters", () => {
  const message = safeErrorMessage(`bad\nname\u0000${"a".repeat(1000)}`);
  assert.ok(message.length <= MAX_ERROR_LENGTH + 1);
  assert.equal(/[\u0000-\u001f\u007f]/.test(message), false);
  assert.match(message, /^bad name/);
  assert.equal(safeErrorMessage(""), "Request failed.");
});

test("rate limiter resets after the window and tracks separate clients", () => {
  let clock = 0;
  const limiter = createRateLimiter({ limit: 2, windowMs: 1_000, now: () => clock });

  assert.equal(limiter.check("a").allowed, true);
  assert.equal(limiter.check("a").allowed, true);
  const blocked = limiter.check("a");
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfter >= 1);

  clock = 1_000;
  assert.equal(limiter.check("a").allowed, true);
  assert.equal(limiter.check("b").allowed, true);
  assert.equal(limiter.size, 2);
});

test("proxy headers are ignored unless TRUST_PROXY is enabled", () => {
  const request = {
    headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1" },
    socket: { remoteAddress: "127.0.0.1" }
  };
  assert.equal(clientKey(request), "127.0.0.1");
  assert.equal(clientKey(request, { trustProxy: true }), "203.0.113.9");
});

test("server applies request timeouts and header caps", () => {
  const server = createStudioServer();
  assert.equal(server.requestTimeout, 15_000);
  assert.equal(server.headersTimeout, 10_000);
  assert.equal(server.keepAliveTimeout, 5_000);
  assert.equal(server.maxHeadersCount, 100);
  assert.equal(server.maxRequestsPerSocket, 100);
});

test("duplicate character names return 400 instead of an internal error", async () => {
  await withStudio(async base => {
    const response = await postJson(base, "/api/studio/plans", {
      ...BRIEF,
      characters: [
        { name: "Mara", description: "A radio operator." },
        { name: "mara", description: "A duplicate." }
      ]
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Duplicate character name/);
  });
});

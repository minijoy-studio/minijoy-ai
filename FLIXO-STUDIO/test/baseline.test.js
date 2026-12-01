/**
 * FLIXO AI STUDIO — test / CI baseline.
 *
 * Purpose: give the FLIXO-STUDIO project a dependency-free, runnable test entry
 * point (`npm test`) plus a small set of security-contract assertions.
 *
 * The canonical FLIXO-STUDIO application code did not exist when this baseline
 * was established. A's current scaffold lives in the monorepo at
 * `FLIXO100/command-center/` (Cloudflare Worker API) and `FLIXO/` (film
 * planning). This suite imports those modules read-only so the baseline carries
 * real coverage instead of placeholders. The imports are existence-guarded: if
 * the scaffold moves into FLIXO-STUDIO/ later, the affected groups skip instead
 * of failing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const studioRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(studioRoot, "..");

async function loadIfPresent(relativePath) {
  const absolute = join(repoRoot, relativePath);
  if (!existsSync(absolute)) return null;
  return import(pathToFileURL(absolute).href);
}

const commandCenter = await loadIfPresent("FLIXO100/command-center/worker.js");
const filmPipeline = await loadIfPresent("FLIXO/film-pipeline.js");

const BASE = "https://command-center.example.test";
const OWNER_TOKEN = "owner-token-0123456789-0123456789-0123456789";
const AI_KEY = "sk-test-not-a-real-key";

function configuredEnv(overrides = {}) {
  return {
    FLIXO_OWNER_TOKEN: OWNER_TOKEN,
    FLIXO_AI_API_URL: "https://api.example.test/v1/responses",
    FLIXO_AI_API_KEY: AI_KEY,
    FLIXO_AI_MODEL: "test-model",
    ...overrides
  };
}

function makeRequest(path, { method = "GET", origin, token, body, rawBody } = {}) {
  const headers = new Headers();
  if (origin !== undefined) headers.set("Origin", origin);
  if (token !== undefined) headers.set("Authorization", `Bearer ${token}`);
  let payload;
  if (rawBody !== undefined) {
    payload = rawBody;
    headers.set("Content-Type", "application/json");
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers.set("Content-Type", "application/json");
  }
  return new Request(`${BASE}${path}`, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : payload
  });
}

test("baseline harness is wired for CI", () => {
  const pkg = JSON.parse(readFileSync(join(studioRoot, "package.json"), "utf8"));
  assert.equal(pkg.scripts.test, "node --test");
  assert.ok(existsSync(join(studioRoot, "ci/flixo-studio-ci.yml")), "CI workflow template must exist");
});

test("command-center scaffold is reachable", { skip: commandCenter === null }, () => {
  assert.equal(typeof commandCenter.default.fetch, "function");
});

test("GET /api/health never leaks the owner token or provider key", { skip: commandCenter === null }, async () => {
  const response = await commandCenter.default.fetch(makeRequest("/api/health"), configuredEnv());
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.equal(text.includes(OWNER_TOKEN), false, "owner token must not appear in a response body");
  assert.equal(text.includes(AI_KEY), false, "provider key must not appear in a response body");
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("POST /api/command requires owner authorization", { skip: commandCenter === null }, async () => {
  const noAuth = await commandCenter.default.fetch(
    makeRequest("/api/command", { method: "POST", body: { command: "x" } }),
    configuredEnv()
  );
  assert.equal(noAuth.status, 401);

  const wrongToken = await commandCenter.default.fetch(
    makeRequest("/api/command", { method: "POST", token: "not-the-owner-token", body: { command: "x" } }),
    configuredEnv()
  );
  assert.equal(wrongToken.status, 401);
});

test("CORS allow-list rejects unknown origins and does not treat '*' as allow-all", { skip: commandCenter === null }, async () => {
  const blocked = await commandCenter.default.fetch(
    makeRequest("/api/health", { origin: "https://evil.example.test" }),
    configuredEnv()
  );
  assert.equal(blocked.status, 403);
  assert.equal(blocked.headers.get("access-control-allow-origin"), null);

  const wildcard = await commandCenter.default.fetch(
    makeRequest("/api/health", { origin: "https://evil.example.test" }),
    configuredEnv({ FLIXO_ALLOWED_ORIGINS: "*" })
  );
  assert.equal(wildcard.status, 403, "a '*' entry must not be honoured as allow-all");
});

test("POST /api/execute refuses to run a specialist without explicit approval", { skip: commandCenter === null }, async () => {
  const response = await commandCenter.default.fetch(
    makeRequest("/api/execute", {
      method: "POST",
      token: OWNER_TOKEN,
      body: { specialistId: "pilot-002", brief: "Bakery launch" }
    }),
    configuredEnv()
  );
  assert.equal(response.status, 400);
  assert.equal((await response.json()).status, "approval_required");
});

test("oversized request bodies are rejected without reaching the provider", { skip: commandCenter === null }, async () => {
  const response = await commandCenter.default.fetch(
    makeRequest("/api/command", { method: "POST", token: OWNER_TOKEN, rawBody: "a".repeat(12001) }),
    configuredEnv()
  );
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /too large/i);
});

test("film planner rejects invalid input with typed errors", { skip: filmPipeline === null }, () => {
  assert.throws(() => filmPipeline.createFilmPlan({}), TypeError);
  assert.throws(
    () => filmPipeline.createFilmPlan({ title: "T", premise: "P", genre: "G", durationMinutes: 7 }),
    RangeError
  );
  assert.throws(
    () => filmPipeline.createFilmPlan({ title: "T", premise: "P", genre: "G", sceneSeconds: 90 }),
    RangeError
  );
});

test("film planner produces an exact-duration scene schedule", { skip: filmPipeline === null }, () => {
  const plan = filmPipeline.createFilmPlan({
    title: "Test Film",
    premise: "A short test.",
    genre: "drama",
    durationMinutes: 30,
    sceneSeconds: 15
  });
  assert.equal(plan.totalSeconds, 1800);
  const last = plan.scenes[plan.scenes.length - 1];
  assert.equal(last.endSeconds, plan.totalSeconds);
  assert.equal(plan.scenes[0].startSeconds, 0);
  for (let i = 1; i < plan.scenes.length; i += 1) {
    assert.equal(plan.scenes[i].startSeconds, plan.scenes[i - 1].endSeconds);
  }
});

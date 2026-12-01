import test from "node:test";
import assert from "node:assert/strict";
import { think } from "../../../FLIXO100/brain.js";
import {
  normalizeProviderResult,
  validateProviderResult,
  validateProviderAdapter,
} from "../contracts/provider-adapter.contract.js";

const ENV = {
  FLIXO_AI_API_URL: "https://provider.test/v1/responses",
  FLIXO_AI_API_KEY: "test-key-not-real",
  FLIXO_AI_MODEL: "test-model",
};

async function withMockFetch(handler, run) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

test("unconfigured provider normalises to provider_not_configured and reports missing env names", async () => {
  const raw = await think("Plan a launch", {}, "en");
  assert.equal(raw.ok, false);
  assert.equal(raw.status, "brain_not_configured");

  const result = normalizeProviderResult(raw);
  assert.equal(result.status, "provider_not_configured");
  assert.deepEqual(result.missing, [
    "FLIXO_AI_API_URL",
    "FLIXO_AI_API_KEY",
    "FLIXO_AI_MODEL",
  ]);
  assert.equal(typeof result.error, "string");

  const report = validateProviderResult(result);
  assert.equal(report.valid, false);
  assert.deepEqual(report.errors, ["externalActionTaken must be the literal false"]);
});

test("successful text generation satisfies the envelope and sends a bounded request", async () => {
  let requestBody;
  let authorization;

  const raw = await withMockFetch(async (url, init) => {
    assert.equal(String(url), ENV.FLIXO_AI_API_URL);
    requestBody = JSON.parse(init.body);
    authorization = init.headers.Authorization;
    return Response.json({ output_text: '{"summary":"draft ready","risks":[]}' });
  }, () => think("Plan a launch", ENV, "en"));

  assert.equal(authorization, `Bearer ${ENV.FLIXO_AI_API_KEY}`);
  assert.equal(requestBody.model, ENV.FLIXO_AI_MODEL);
  assert.equal(requestBody.text.format.type, "json_object");
  assert.equal(requestBody.input.length, 2);

  assert.equal(raw.ok, true);
  assert.equal(raw.status, "plan_ready_for_review");
  assert.deepEqual(raw.plan, { summary: "draft ready", risks: [] });
  assert.equal(raw.externalActionTaken, false);

  const report = validateProviderResult(raw);
  assert.deepEqual(report.errors, []);
  assert.equal(report.valid, true);
});

test("provider 5xx returns an envelope, never a throw, and exposes a truncated error", async () => {
  const raw = await withMockFetch(
    async () => new Response("upstream exploded", { status: 500 }),
    () => think("Plan a launch", ENV, "en"),
  );

  assert.equal(raw.ok, false);
  assert.equal(raw.status, "provider_error");
  assert.equal(raw.httpStatus, 500);

  const result = normalizeProviderResult(raw);
  assert.equal(result.error, "upstream exploded");
  assert.equal(validateProviderResult(result).errors[0], "externalActionTaken must be the literal false");
});

test("empty model output maps to empty_response and still reports missing fields", async () => {
  const raw = await withMockFetch(
    async () => Response.json({ output: [] }),
    () => think("Plan a launch", ENV, "en"),
  );

  const result = normalizeProviderResult(raw);
  assert.equal(result.status, "empty_response");
  assert.equal(result.ok, false);

  const errors = validateProviderResult(result).errors;
  assert.ok(errors.includes("error is required when ok is false"), errors.join("; "));
  assert.ok(errors.includes("externalActionTaken must be the literal false"), errors.join("; "));
});

test("envelope validation rejects side effects, credential keys and unbounded errors", () => {
  const valid = { ok: false, status: "provider_error", error: "boom", externalActionTaken: false };
  assert.equal(validateProviderResult(valid).valid, true);

  const sideEffect = validateProviderResult({ ...valid, externalActionTaken: true });
  assert.equal(sideEffect.valid, false);

  const credential = validateProviderResult({ ...valid, apiKey: "leaked" });
  assert.equal(credential.valid, false);
  assert.match(credential.errors.join("; "), /credential-like key "apiKey"/);

  const notConfigured = validateProviderResult({
    ok: false, status: "provider_not_configured", error: "missing", missing: [], externalActionTaken: false,
  });
  assert.equal(notConfigured.valid, false);
  assert.match(notConfigured.errors.join("; "), /missing must be a non-empty array/);

  const longError = validateProviderResult({
    ...valid, error: "x".repeat(1001),
  });
  assert.equal(longError.valid, false);

  assert.equal(validateProviderResult(null).valid, false);
  assert.equal(validateProviderResult({ ok: true, status: "ok", externalActionTaken: false }).valid, true);
});

test("adapter surface requires the methods implied by its kind", () => {
  const textAdapter = {
    id: "mock-text",
    kind: "text",
    requiredConfig: ["MOCK_KEY"],
    describe: () => ({}),
    health: () => ({}),
    generate: async () => ({}),
  };
  assert.deepEqual(validateProviderAdapter(textAdapter).errors, []);

  const queueAdapter = {
    id: "mock-queue",
    kind: "video_queue",
    requiredConfig: ["MOCK_KEY"],
    describe: () => ({}),
    health: () => ({}),
    submit: async () => ({}),
    poll: async () => ({}),
    fetchResult: async () => ({}),
  };
  assert.deepEqual(validateProviderAdapter(queueAdapter).errors, []);

  const incomplete = validateProviderAdapter({ ...textAdapter, generate: undefined });
  assert.equal(incomplete.valid, false);
  assert.match(incomplete.errors.join("; "), /generate\(\) is required/);

  const badKind = validateProviderAdapter({ ...textAdapter, kind: "audio" });
  assert.equal(badKind.valid, false);

  const badId = validateProviderAdapter({ ...textAdapter, id: "Mock_Text" });
  assert.equal(badId.valid, false);
});

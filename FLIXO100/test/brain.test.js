import test from "node:test";
import assert from "node:assert/strict";
import { buildBrainMessages, resolveModelConfig, think, FLIXO_DIVISIONS } from "../brain.js";

const ENV = {
  FLIXO_AI_API_URL: "https://model.test/v1/responses",
  FLIXO_AI_API_KEY: "test-key",
  FLIXO_AI_MODEL: "test-model"
};

function fakeFetch(response) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return response;
  };
  return { fetchImpl, calls };
}

test("resolveModelConfig reports every missing provider setting", () => {
  const result = resolveModelConfig({});
  assert.equal(result.ok, false);
  assert.equal(result.status, "brain_not_configured");
  assert.deepEqual(result.missing, ["FLIXO_AI_API_URL", "FLIXO_AI_API_KEY", "FLIXO_AI_MODEL"]);
});

test("resolveModelConfig treats blank values as missing", () => {
  const result = resolveModelConfig({ ...ENV, FLIXO_AI_MODEL: "   " });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ["FLIXO_AI_MODEL"]);
});

test("resolveModelConfig returns trimmed provider settings", () => {
  const result = resolveModelConfig({
    FLIXO_AI_API_URL: ` ${ENV.FLIXO_AI_API_URL} `,
    FLIXO_AI_API_KEY: ` ${ENV.FLIXO_AI_API_KEY} `,
    FLIXO_AI_MODEL: ` ${ENV.FLIXO_AI_MODEL} `
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.config, {
    url: ENV.FLIXO_AI_API_URL,
    apiKey: ENV.FLIXO_AI_API_KEY,
    model: ENV.FLIXO_AI_MODEL
  });
});

test("buildBrainMessages validates the task and embeds language and task", () => {
  assert.throws(() => buildBrainMessages(""), /non-empty task/i);
  assert.throws(() => buildBrainMessages("a".repeat(8001)), /too long/i);

  const messages = buildBrainMessages("Plan a bakery launch", "en");
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, "system");
  assert.match(messages[0].content, /FLIXO/);
  assert.equal(messages[1].role, "user");
  assert.match(messages[1].content, /Response language: en\./);
  assert.match(messages[1].content, /\nTask\/opportunity:\n<<<FLIXO_UNTRUSTED_START>>>/);
  assert.match(messages[1].content, /Plan a bakery launch/);
  assert.match(messages[1].content, /<<<FLIXO_UNTRUSTED_END>>>$/);
});

test("buildBrainMessages advertises the shared divisions", () => {
  const [system] = buildBrainMessages("task", "ru");
  for (const division of FLIXO_DIVISIONS) {
    assert.ok(system.content.includes(division), `missing division: ${division}`);
  }
});

test("think does not call the injected fetch when the brain is unconfigured", async () => {
  let called = false;
  const result = await think("Plan a task", {}, "ru", {
    fetch: async () => {
      called = true;
      throw new Error("fetch should not be called");
    }
  });
  assert.equal(called, false);
  assert.equal(result.ok, false);
  assert.equal(result.status, "brain_not_configured");
});

test("think sends an authenticated request and returns a parsed plan", async () => {
  const { fetchImpl, calls } = fakeFetch({
    ok: true,
    status: 200,
    json: async () => ({ output_text: JSON.stringify({ recommendedDivision: "video and animation" }) })
  });

  const result = await think("Plan a promo video", ENV, "en", { fetch: fetchImpl });

  assert.equal(result.ok, true);
  assert.equal(result.status, "plan_ready_for_review");
  assert.deepEqual(result.plan, { recommendedDivision: "video and animation" });
  assert.equal(result.externalActionTaken, false);
  assert.equal(result.requiresHumanApproval, true);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, ENV.FLIXO_AI_API_URL);
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.Authorization, "Bearer test-key");
  assert.equal(calls[0].options.headers["Content-Type"], "application/json");

  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.model, ENV.FLIXO_AI_MODEL);
  assert.equal(body.temperature, 0.3);
  assert.deepEqual(body.text, { format: { type: "json_object" } });
  assert.equal(body.input[0].role, "system");
  assert.match(body.input[1].content, /Plan a promo video/);
});

test("think extracts output text from structured output items", async () => {
  const { fetchImpl } = fakeFetch({
    ok: true,
    status: 200,
    json: async () => ({
      output: [{ content: [{ type: "output_text", text: JSON.stringify({ nextAction: "review" }) }] }]
    })
  });

  const result = await think("Plan a task", ENV, "ru", { fetch: fetchImpl });

  assert.equal(result.status, "plan_ready_for_review");
  assert.deepEqual(result.plan, { nextAction: "review" });
});

test("think returns provider_error with the HTTP status and detail", async () => {
  const { fetchImpl } = fakeFetch({
    ok: false,
    status: 429,
    text: async () => "rate limited"
  });

  const result = await think("Plan a task", ENV, "ru", { fetch: fetchImpl });

  assert.equal(result.ok, false);
  assert.equal(result.status, "provider_error");
  assert.equal(result.httpStatus, 429);
  assert.equal(result.detail, "rate limited");
});

test("think reports an empty model response", async () => {
  const { fetchImpl } = fakeFetch({ ok: true, status: 200, json: async () => ({ output: [] }) });

  const result = await think("Plan a task", ENV, "ru", { fetch: fetchImpl });

  assert.equal(result.ok, false);
  assert.equal(result.status, "empty_model_response");
});

test("think keeps non-JSON model output as a text plan", async () => {
  const { fetchImpl } = fakeFetch({ ok: true, status: 200, json: async () => ({ output_text: "not json" }) });

  const result = await think("Plan a task", ENV, "ru", { fetch: fetchImpl });

  assert.equal(result.ok, true);
  assert.equal(result.status, "text_plan_ready_for_review");
  assert.equal(result.planText, "not json");
  assert.equal(result.requiresHumanApproval, true);
  assert.equal(result.externalActionTaken, false);
});

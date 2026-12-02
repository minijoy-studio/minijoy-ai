import test from "node:test";
import assert from "node:assert/strict";
import {
  BRAIN_ADAPTER_ID,
  FLIXO_DIVISIONS,
  brainAdapter,
  buildBrainMessages,
  describe,
  health,
  resolveModelConfig,
  think
} from "../brain.js";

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

function assertFailureEnvelope(result, status) {
  assert.equal(result.ok, false);
  assert.equal(result.status, status);
  assert.equal(result.externalActionTaken, false);
  assert.equal(typeof result.error, "string");
  assert.ok(result.error.length > 0);
  assert.ok(result.error.length <= 1000);
  assert.equal("detail" in result, false);
  assert.equal("message" in result, false);
}

test("resolveModelConfig reports every missing provider setting", () => {
  const result = resolveModelConfig({});
  assertFailureEnvelope(result, "provider_not_configured");
  assert.deepEqual(result.missing, ["FLIXO_AI_API_URL", "FLIXO_AI_API_KEY", "FLIXO_AI_MODEL"]);
});

test("resolveModelConfig treats blank values as missing", () => {
  const result = resolveModelConfig({ ...ENV, FLIXO_AI_MODEL: "   " });
  assertFailureEnvelope(result, "provider_not_configured");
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

test("health reports configuration without revealing values", () => {
  assert.deepEqual(health(), { configured: false, missing: ["FLIXO_AI_API_URL", "FLIXO_AI_API_KEY", "FLIXO_AI_MODEL"] });
  assert.deepEqual(health({ env: { ...ENV, FLIXO_AI_API_KEY: "" } }), {
    configured: false,
    missing: ["FLIXO_AI_API_KEY"]
  });
  assert.deepEqual(health({ env: ENV }), { configured: true, missing: [] });
});

test("describe returns the ADR-0003 adapter metadata", () => {
  const info = describe();
  assert.equal(info.id, BRAIN_ADAPTER_ID);
  assert.equal(info.kind, "text");
  assert.ok(Array.isArray(info.capabilities));
  assert.equal(JSON.stringify(info).includes(ENV.FLIXO_AI_API_KEY), false);
});

test("brainAdapter exposes the contract surface and delegates to think", async () => {
  assert.equal(brainAdapter.id, BRAIN_ADAPTER_ID);
  assert.equal(brainAdapter.kind, "text");
  assert.deepEqual(brainAdapter.requiredConfig, ["FLIXO_AI_API_URL", "FLIXO_AI_API_KEY", "FLIXO_AI_MODEL"]);
  for (const method of ["describe", "health", "generate"]) {
    assert.equal(typeof brainAdapter[method], "function");
  }

  const { fetchImpl, calls } = fakeFetch({
    ok: true,
    status: 200,
    json: async () => ({ output_text: JSON.stringify({ nextAction: "review" }) })
  });
  const result = await brainAdapter.generate({ task: "Plan a launch", env: ENV, fetch: fetchImpl });

  assert.equal(result.ok, true);
  assert.equal(result.externalActionTaken, false);
  assert.equal(calls.length, 1);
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

test("think does not call the injected fetch when the provider is unconfigured", async () => {
  let called = false;
  const result = await think("Plan a task", {}, "ru", {
    fetch: async () => {
      called = true;
      throw new Error("fetch should not be called");
    }
  });
  assert.equal(called, false);
  assertFailureEnvelope(result, "provider_not_configured");
});

test("think sends an authenticated, bounded request and returns a parsed plan", async () => {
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
  assert.equal(calls[0].options.signal instanceof AbortSignal, true);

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

test("think maps a provider 5xx to a redacted provider_error envelope", async () => {
  const { fetchImpl } = fakeFetch({
    ok: false,
    status: 500,
    text: async () => `upstream exploded with ${ENV.FLIXO_AI_API_KEY}`
  });

  const result = await think("Plan a task", ENV, "ru", { fetch: fetchImpl });

  assertFailureEnvelope(result, "provider_error");
  assert.equal(result.httpStatus, 500);
  assert.equal(result.error.includes(ENV.FLIXO_AI_API_KEY), false);
  assert.match(result.error, /\[REDACTED\]/);
});

test("think maps HTTP 429 to rate_limited", async () => {
  const { fetchImpl } = fakeFetch({ ok: false, status: 429, text: async () => "slow down" });

  const result = await think("Plan a task", ENV, "ru", { fetch: fetchImpl });

  assertFailureEnvelope(result, "rate_limited");
  assert.equal(result.httpStatus, 429);
  assert.equal(result.error, "slow down");
});

test("think truncates provider errors to 1000 characters", async () => {
  const { fetchImpl } = fakeFetch({ ok: false, status: 500, text: async () => "x".repeat(1500) });

  const result = await think("Plan a task", ENV, "ru", { fetch: fetchImpl });

  assertFailureEnvelope(result, "provider_error");
  assert.equal(result.error.length, 1000);
});

test("think maps an empty model response to empty_response", async () => {
  const { fetchImpl } = fakeFetch({ ok: true, status: 200, json: async () => ({ output: [] }) });

  const result = await think("Plan a task", ENV, "ru", { fetch: fetchImpl });

  assertFailureEnvelope(result, "empty_response");
});

test("think maps malformed provider JSON to invalid_provider_response", async () => {
  const { fetchImpl } = fakeFetch({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError("Unexpected token");
    }
  });

  const result = await think("Plan a task", ENV, "ru", { fetch: fetchImpl });

  assertFailureEnvelope(result, "invalid_provider_response");
});

test("think returns provider_error when the transport throws", async () => {
  const fetchImpl = async () => {
    throw new Error(`socket closed for ${ENV.FLIXO_AI_API_KEY}`);
  };

  const result = await think("Plan a task", ENV, "ru", { fetch: fetchImpl });

  assertFailureEnvelope(result, "provider_error");
  assert.equal(result.error.includes(ENV.FLIXO_AI_API_KEY), false);
});

test("think aborts a hung provider call and reports timeout", async () => {
  const fetchImpl = (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => {
      reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    });
  });

  const result = await think("Plan a task", ENV, "ru", { fetch: fetchImpl, timeoutMs: 100 });

  assertFailureEnvelope(result, "timeout");
  assert.match(result.error, /timed out/i);
});

test("think honours a caller abort signal", async () => {
  const controller = new AbortController();
  controller.abort();
  const fetchImpl = async (url, { signal }) => {
    assert.equal(signal.aborted, true);
    throw Object.assign(new Error("aborted"), { name: "AbortError" });
  };

  const result = await think("Plan a task", ENV, "ru", { fetch: fetchImpl, signal: controller.signal });

  assertFailureEnvelope(result, "timeout");
  assert.match(result.error, /aborted/i);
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

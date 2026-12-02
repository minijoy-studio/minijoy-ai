/**
 * Independent QA coverage for the FLIXO Command Center Worker: auth, CORS,
 * body limits, malformed input, and the two owner-approved flows.
 */
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../FLIXO100/command-center/worker.js";
import { buildBrainMessages } from "../FLIXO100/brain.js";

const OWNER = "owner-token-0123456789abcdef0123456789";
const ALLOWED = "https://console.example";
const AI_URL = "https://ai.example/v1/responses";

function env(overrides = {}) {
  return {
    FLIXO_OWNER_TOKEN: OWNER,
    FLIXO_AI_API_URL: AI_URL,
    FLIXO_AI_API_KEY: "ai-key",
    FLIXO_AI_MODEL: "test-model",
    FLIXO_ALLOWED_ORIGINS: ALLOWED,
    ...overrides,
  };
}

function request(path, { method = "GET", body, auth, origin } = {}) {
  const headers = new Headers();
  if (auth) headers.set("authorization", auth);
  if (origin) headers.set("origin", origin);
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request(`https://command.test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)),
  });
}

function planJson() {
  return JSON.stringify({
    commandSummary: "Plan a coffee shop content calendar",
    specialistId: "pilot-002",
    taskBrief: "Create a seven-day content calendar for a Bishkek coffee shop.",
    whyThisSpecialist: "The task is social content planning.",
    missingInformation: [],
    riskNotes: [],
    ownerApprovalRequired: true,
    nextStep: "Owner reviews the proposal.",
  });
}

async function withProvider(fn) {
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ output_text: planJson() });
  try { return await fn(); } finally { globalThis.fetch = original; }
}

const AUTH = `Bearer ${OWNER}`;

test("FLIXO100: health reports configuration state without leaking secrets", async () => {
  const empty = await worker.fetch(request("/api/health"), {});
  assert.equal(empty.status, 200);
  const emptyBody = await empty.json();
  assert.equal(emptyBody.aiConfigured, false);
  assert.equal(emptyBody.ownerAuthConfigured, false);

  const configured = await worker.fetch(request("/api/health"), env());
  const configuredBody = await configured.json();
  assert.equal(configuredBody.aiConfigured, true);
  assert.equal(configuredBody.ownerAuthConfigured, true);
  assert.equal(JSON.stringify(configuredBody).includes(OWNER), false);
});

test("FLIXO100: missing, wrong and short owner tokens are rejected", async () => {
  const missing = await worker.fetch(request("/api/command", {
    method: "POST", body: { command: "Plan a week of posts." },
  }), env());
  assert.equal(missing.status, 401);

  const wrong = await worker.fetch(request("/api/command", {
    method: "POST", auth: "Bearer wrong-token", body: { command: "Plan a week of posts." },
  }), env());
  assert.equal(wrong.status, 401);

  const short = "short-owner-token";
  const shortResponse = await worker.fetch(request("/api/command", {
    method: "POST", auth: `Bearer ${short}`, body: { command: "Plan a week of posts." },
  }), env({ FLIXO_OWNER_TOKEN: short }));
  assert.equal(shortResponse.status, 401);
});

test("FLIXO100: a valid owner without provider configuration gets 503", async () => {
  const response = await worker.fetch(request("/api/command", {
    method: "POST", auth: AUTH, body: { command: "Plan a week of posts." },
  }), env({ FLIXO_AI_API_URL: "" }));
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.status, "brain_not_configured");
});

test("FLIXO100: a valid owner command returns a reviewable plan", async () => {
  await withProvider(async () => {
    const response = await worker.fetch(request("/api/command", {
      method: "POST", auth: AUTH,
      body: { command: "Plan a week of posts for a coffee shop.", language: "en" },
    }), env());
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.plan.specialistId, "pilot-002");
    assert.equal(body.requiresHumanApproval, true);
    assert.equal(body.externalActionTaken, false);
  });
});

test("FLIXO100: execute requires explicit approval", async () => {
  const denied = await worker.fetch(request("/api/execute", {
    method: "POST", auth: AUTH,
    body: { approval: false, specialistId: "pilot-002", brief: "Plan posts." },
  }), env());
  assert.equal(denied.status, 400);
  assert.equal((await denied.json()).status, "approval_required");

  await withProvider(async () => {
    const approved = await worker.fetch(request("/api/execute", {
      method: "POST", auth: AUTH,
      body: { approval: true, specialistId: "pilot-002", brief: "Plan posts." },
    }), env());
    assert.equal(approved.status, 200);
    assert.equal((await approved.json()).ok, true);
  });
});

test("FLIXO100: invalid JSON, null body and oversized body are rejected cleanly", async () => {
  const invalidJson = await worker.fetch(request("/api/command", {
    method: "POST", auth: AUTH, body: "{not-json",
  }), env());
  assert.equal(invalidJson.status, 400);
  assert.match((await invalidJson.json()).error, /valid JSON/);

  const nullBody = await worker.fetch(request("/api/command", {
    method: "POST", auth: AUTH, body: "null",
  }), env());
  assert.equal(nullBody.status, 400);
  assert.match((await nullBody.json()).error, /JSON object/);

  const oversized = await worker.fetch(request("/api/command", {
    method: "POST", auth: AUTH,
    body: { command: "ok", padding: "😀".repeat(4000) },
  }), env());
  assert.equal(oversized.status, 400);
  assert.match((await oversized.json()).error, /too large/);
});

test("FLIXO100: CORS reflects only the allowlisted origin", async () => {
  const denied = await worker.fetch(request("/api/health", {
    origin: "https://attacker.example",
  }), env());
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("access-control-allow-origin"), null);

  const allowed = await worker.fetch(request("/api/health", { origin: ALLOWED }), env());
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("access-control-allow-origin"), ALLOWED);
  assert.match(allowed.headers.get("vary"), /Origin/i);
});

test("FLIXO100: preflight advertises Authorization and rejects other origins", async () => {
  const allowed = await worker.fetch(request("/api/command", {
    method: "OPTIONS", origin: ALLOWED,
  }), env());
  assert.equal(allowed.status, 204);
  assert.match(allowed.headers.get("access-control-allow-headers"), /authorization/i);

  const denied = await worker.fetch(request("/api/command", {
    method: "OPTIONS", origin: "https://attacker.example",
  }), env());
  assert.equal(denied.status, 403);
});

test("FLIXO100: unknown routes and wrong methods are 404", async () => {
  const unknown = await worker.fetch(request("/api/unknown"), env());
  assert.equal(unknown.status, 404);

  const wrongMethod = await worker.fetch(request("/api/command", { method: "GET" }), env());
  assert.equal(wrongMethod.status, 404);
});

test("FLIXO100: brain prompts use real newlines, not literal backslash-n", () => {
  const [, user] = buildBrainMessages("Plan a launch.", "en");
  assert.match(user.content, /\nTask\/opportunity:\n/);
  assert.equal(user.content.includes("\\n"), false);
});

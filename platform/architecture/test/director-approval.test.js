/**
 * Behavioural check for the FLIXO 1000 AI approval gate. AGENTS.md recorded
 * that `runApprovedAssignment()` was covered "only by reading the code"; this
 * suite closes that gap without editing the project (see ADR-0001).
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  DIRECTOR_CAPABILITIES,
  planOwnerCommand,
  runApprovedAssignment,
} from "../../../FLIXO100/director.js";

const ENV = {
  FLIXO_AI_API_URL: "https://provider.test/v1/responses",
  FLIXO_AI_API_KEY: "test-key-not-real",
  FLIXO_AI_MODEL: "test-model",
};

async function withFetch(handler, run) {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (...args) => {
    calls += 1;
    return handler(...args);
  };
  try {
    const value = await run();
    return { value, calls };
  } finally {
    globalThis.fetch = original;
  }
}

function providerPlan(plan) {
  return async () => Response.json({ output_text: JSON.stringify(plan) });
}

test("assignment without literal approval never reaches the provider", async () => {
  for (const approval of [undefined, false, "true", 1]) {
    const { value, calls } = await withFetch(
      () => assert.fail("provider must not be called without approval"),
      () => runApprovedAssignment({
        approval, specialistId: "pilot-002", brief: "Write a calendar", env: ENV,
      }),
    );
    assert.equal(value.ok, false, `approval=${JSON.stringify(approval)}`);
    assert.equal(value.status, "approval_required");
    assert.equal(value.externalActionTaken, false);
    assert.equal(calls, 0);
  }
});

test("an unknown specialist is refused after approval", async () => {
  const { value, calls } = await withFetch(
    () => assert.fail("provider must not be called for an unknown specialist"),
    () => runApprovedAssignment({
      approval: true, specialistId: "pilot-999", brief: "Do work", env: ENV,
    }),
  );
  assert.equal(value.ok, false);
  assert.equal(value.status, "unknown_or_unavailable_specialist");
  assert.equal(value.externalActionTaken, false);
  assert.equal(calls, 0);
});

test("briefs are bounded before any provider call", async () => {
  await assert.rejects(
    () => runApprovedAssignment({ approval: true, specialistId: "pilot-002", brief: "   ", env: ENV }),
    /non-empty owner command/i,
  );
  await assert.rejects(
    () => runApprovedAssignment({ approval: true, specialistId: "pilot-002", brief: "x".repeat(6001), env: ENV }),
    /too long/i,
  );
});

test("an approved assignment runs one specialist and reports no external action", async () => {
  let body;
  const { value, calls } = await withFetch(async (url, init) => {
    assert.equal(String(url), ENV.FLIXO_AI_API_URL);
    body = JSON.parse(init.body);
    return Response.json({ output_text: '{"summary":"listing draft","deliverable":"copy"}' });
  }, () => runApprovedAssignment({
    approval: true, specialistId: "pilot-004", brief: "Teddy bear, cotton, 30 cm", language: "en", env: ENV,
  }));

  assert.equal(calls, 1);
  assert.equal(body.model, ENV.FLIXO_AI_MODEL);
  assert.match(body.input[1].content, /Customer brief/);
  assert.match(body.input[1].content, /Teddy bear, cotton, 30 cm/);
  assert.equal(value.ok, true);
  assert.equal(value.plan.summary, "listing draft");
  assert.equal(value.externalActionTaken, false);
  assert.equal(value.requiresHumanApproval, true);
});

test("director proposals reject empty or oversized owner commands", async () => {
  await assert.rejects(() => planOwnerCommand({ command: "", env: ENV }), /non-empty owner command/i);
  await assert.rejects(() => planOwnerCommand({ command: "x".repeat(6001), env: ENV }), /too long/i);
});

test("an unconfigured director reports missing config instead of throwing", async () => {
  const { value, calls } = await withFetch(
    () => assert.fail("unconfigured provider must not call fetch"),
    () => planOwnerCommand({ command: "Plan a launch", env: {} }),
  );
  assert.equal(value.ok, false);
  assert.equal(value.status, "brain_not_configured");
  assert.deepEqual(value.missing, ["FLIXO_AI_API_URL", "FLIXO_AI_API_KEY", "FLIXO_AI_MODEL"]);
  assert.equal(calls, 0);
});

test("the director clears a specialist it is not allowed to assign", async () => {
  const { value } = await withFetch(
    providerPlan({
      commandSummary: "Something outside the pilot",
      specialistId: "pilot-999",
      taskBrief: "Unknown work",
      missingInformation: [],
      riskNotes: [],
    }),
    () => planOwnerCommand({ command: "Do something outside the pilot", language: "en", env: ENV }),
  );

  assert.equal(value.ok, true);
  assert.equal(value.plan.specialistId, null);
  assert.equal(value.plan.ownerApprovalRequired, true);
  assert.equal(value.status, "director_proposal_ready_for_owner_review");
  assert.equal(value.externalActionTaken, false);
  assert.equal(value.requiresHumanApproval, true);
});

test("an allowed specialist still requires owner approval", async () => {
  const { value } = await withFetch(
    providerPlan({
      commandSummary: "Seven-day calendar",
      specialistId: "pilot-002",
      taskBrief: "Instagram calendar for a bakery",
      missingInformation: [],
      riskNotes: [],
    }),
    () => planOwnerCommand({ command: "Plan a week of Instagram posts", language: "en", env: ENV }),
  );

  assert.equal(value.plan.specialistId, "pilot-002");
  assert.equal(value.plan.ownerApprovalRequired, true);
  assert.equal(value.externalActionTaken, false);
});

test("director capabilities forbid autonomous external action", () => {
  assert.equal(DIRECTOR_CAPABILITIES.canExecuteWithoutApproval, false);
  assert.equal(DIRECTOR_CAPABILITIES.canContactCustomers, false);
  assert.equal(DIRECTOR_CAPABILITIES.canPublish, false);
  assert.equal(DIRECTOR_CAPABILITIES.canSpendMoney, false);
  assert.equal(DIRECTOR_CAPABILITIES.canProcessPayments, false);
  assert.deepEqual(DIRECTOR_CAPABILITIES.availableSpecialists, ["pilot-002", "pilot-004"]);
});

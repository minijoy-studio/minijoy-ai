import test from "node:test";
import assert from "node:assert/strict";
import { planOwnerCommand, runApprovedAssignment, DIRECTOR_CAPABILITIES } from "../director.js";

function fakeAdapter(result) {
  const calls = [];
  const adapter = async (prompt, env, language) => {
    calls.push({ prompt, env, language });
    return result;
  };
  return { adapter, calls };
}

test("planOwnerCommand rejects a missing or blank command before calling the model", async () => {
  let called = false;
  const modelAdapter = async () => {
    called = true;
    return { ok: true };
  };
  for (const command of [undefined, null, 42, "", "   "]) {
    await assert.rejects(
      () => planOwnerCommand({ command, modelAdapter }),
      /non-empty owner command/i
    );
  }
  assert.equal(called, false);
});

test("planOwnerCommand rejects an over-long command", async () => {
  await assert.rejects(
    () => planOwnerCommand({ command: "a".repeat(6001), modelAdapter: async () => ({ ok: true }) }),
    /too long/i
  );
});

test("planOwnerCommand rejects a non-function model adapter", async () => {
  await assert.rejects(
    () => planOwnerCommand({ command: "Plan a week of posts", modelAdapter: "not-a-function" }),
    /model adapter function is required/i
  );
});

test("planOwnerCommand surfaces the unconfigured brain without network access", async () => {
  const result = await planOwnerCommand({ command: "Plan a week of posts", env: {} });
  assert.equal(result.ok, false);
  assert.equal(result.status, "provider_not_configured");
  assert.deepEqual(result.missing, ["FLIXO_AI_API_URL", "FLIXO_AI_API_KEY", "FLIXO_AI_MODEL"]);
});

test("planOwnerCommand forwards the command, env and language to the model adapter", async () => {
  const { adapter, calls } = fakeAdapter({
    ok: true,
    status: "plan_ready_for_review",
    plan: { specialistId: "pilot-002", commandSummary: "Weekly calendar" }
  });
  const env = { FLIXO_AI_MODEL: "test-model" };

  await planOwnerCommand({
    command: "Create a 7-day Instagram calendar for a bakery",
    language: "en",
    env,
    modelAdapter: adapter
  });

  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /Create a 7-day Instagram calendar for a bakery/);
  assert.match(calls[0].prompt, /proposal only/i);
  assert.equal(calls[0].env, env);
  assert.equal(calls[0].language, "en");
});

test("planOwnerCommand marks an allowed specialist proposal ready for owner review", async () => {
  const { adapter } = fakeAdapter({
    ok: true,
    status: "plan_ready_for_review",
    plan: { specialistId: "pilot-002", commandSummary: "Weekly calendar", ownerApprovalRequired: false }
  });

  const result = await planOwnerCommand({ command: "Plan a week of posts", modelAdapter: adapter });

  assert.equal(result.ok, true);
  assert.equal(result.status, "director_proposal_ready_for_owner_review");
  assert.equal(result.plan.specialistId, "pilot-002");
  assert.equal(result.plan.ownerApprovalRequired, true);
  assert.equal(result.requiresHumanApproval, true);
  assert.equal(result.externalActionTaken, false);
});

test("planOwnerCommand blocks a specialist outside the pilot allowlist", async () => {
  const { adapter } = fakeAdapter({
    ok: true,
    status: "plan_ready_for_review",
    plan: { specialistId: "pilot-999", ownerApprovalRequired: false, nextStep: "run it" }
  });

  const result = await planOwnerCommand({ command: "Do something unsupported", modelAdapter: adapter });

  assert.equal(result.plan.specialistId, null);
  assert.equal(result.plan.ownerApprovalRequired, true);
  assert.match(result.plan.nextStep, /manual review/i);
  assert.equal(result.externalActionTaken, false);
});

test("planOwnerCommand keeps a null specialist as null", async () => {
  const { adapter } = fakeAdapter({
    ok: true,
    status: "plan_ready_for_review",
    plan: { specialistId: null, missingInformation: ["product facts"] }
  });

  const result = await planOwnerCommand({ command: "Write something vague", modelAdapter: adapter });

  assert.equal(result.plan.specialistId, null);
  assert.equal(result.plan.ownerApprovalRequired, true);
  assert.deepEqual(result.plan.missingInformation, ["product facts"]);
});

test("planOwnerCommand passes provider errors through unchanged", async () => {
  const providerError = { ok: false, status: "provider_error", httpStatus: 500, error: "boom", externalActionTaken: false };
  const { adapter } = fakeAdapter(providerError);

  const result = await planOwnerCommand({ command: "Plan a week of posts", modelAdapter: adapter });

  assert.deepEqual(result, providerError);
});

test("planOwnerCommand keeps a text-only plan as a text proposal", async () => {
  const { adapter } = fakeAdapter({
    ok: true,
    status: "text_plan_ready_for_review",
    planText: "1. Define the audience"
  });

  const result = await planOwnerCommand({ command: "Plan a week of posts", modelAdapter: adapter });

  assert.equal(result.ok, true);
  assert.equal(result.status, "text_plan_ready_for_review");
  assert.equal(result.plan, undefined);
  assert.equal(result.planText, "1. Define the audience");
  assert.equal(result.requiresHumanApproval, true);
  assert.equal(result.externalActionTaken, false);
});

test("runApprovedAssignment refuses to run without explicit approval", async () => {
  const result = await runApprovedAssignment({
    approval: false,
    specialistId: "pilot-002",
    brief: "Plan a week of posts"
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, "approval_required");
  assert.equal(result.externalActionTaken, false);
});

test("runApprovedAssignment rejects an unknown specialist", async () => {
  const result = await runApprovedAssignment({
    approval: true,
    specialistId: "pilot-999",
    brief: "Do something"
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, "unknown_or_unavailable_specialist");
  assert.equal(result.externalActionTaken, false);
});

test("runApprovedAssignment reports an unconfigured brain for an allowed specialist", async () => {
  const result = await runApprovedAssignment({
    approval: true,
    specialistId: "pilot-002",
    brief: "A bakery in Bishkek wants weekday lunch customers",
    env: {}
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, "provider_not_configured");
});

test("DIRECTOR_CAPABILITIES keeps external actions behind human approval", () => {
  assert.equal(DIRECTOR_CAPABILITIES.canExecuteWithoutApproval, false);
  assert.equal(DIRECTOR_CAPABILITIES.canContactCustomers, false);
  assert.equal(DIRECTOR_CAPABILITIES.canPublish, false);
  assert.equal(DIRECTOR_CAPABILITIES.canSpendMoney, false);
  assert.equal(DIRECTOR_CAPABILITIES.canProcessPayments, false);
});

import test from "node:test";
import assert from "node:assert/strict";

import { createBusinessRuntime } from "../src/runtime.js";
import { GateError } from "../src/approval-gate.js";
import { ACTION_KINDS } from "../src/action-kinds.js";

const BUDGET_USD = 10_000;
const OWNER = { id: "owner-1", role: "owner" };
const FINANCE = { id: "finance-1", role: "finance_lead" };
const HUMANS = new Set([OWNER.id, FINANCE.id]);
const AGENTS = ["agent-sales", "agent-video", "agent-growth", "agent-support", "agent-pricing"];
const MONEY_KINDS = Object.entries(ACTION_KINDS).filter(([, spec]) => spec.effect === "money").map(([kind]) => kind);
const EXTERNAL_KINDS = Object.entries(ACTION_KINDS).filter(([, spec]) => spec.effect === "external").map(([kind]) => kind);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rng, list) => list[Math.floor(rng() * list.length)];

function buildRun(seed, steps) {
  const rng = mulberry32(seed);
  const calls = [];
  let failNext = false;
  const { gate } = createBusinessRuntime({
    budgets: { USD: BUDGET_USD, KGS: 1_000_000 },
    approvers: [OWNER, FINANCE],
    transport: async (request) => {
      calls.push(request);
      if (failNext) {
        failNext = false;
        throw new Error("simulated transport failure");
      }
      return { ok: true };
    },
  });

  const issuedGrants = new Set();
  const requests = [];
  const grants = [];

  const requestKind = () => (rng() < 0.55 ? pick(rng, MONEY_KINDS) : pick(rng, EXTERNAL_KINDS));

  const doRequest = () => {
    const kind = requestKind();
    const amountMinor = ACTION_KINDS[kind].amountRequired ? 1 + Math.floor(rng() * 4_000) : 0;
    const params = { ref: `p-${requests.length}`, tag: Math.floor(rng() * 5) };
    const requestedBy = pick(rng, AGENTS);
    const record = gate.requestApproval({ kind, params, amountMinor, currency: "USD", requestedBy });
    requests.push({ ...record, params });
    return record;
  };

  const doApprove = () => {
    const pending = gate.pendingRequests();
    if (pending.length === 0) return;
    const target = pick(rng, pending);
    const approverId = rng() < 0.85 ? pick(rng, [OWNER.id, FINANCE.id]) : "agent-sales";
    try {
      const grant = gate.approve(target.requestId, { approverId });
      issuedGrants.add(grant.grantId);
      grants.push(grant);
    } catch (error) {
      assert.ok(error instanceof GateError, "approval failures must be typed gate errors");
    }
  };

  const doExecute = async () => {
    if (grants.length === 0) return;
    const grant = pick(rng, grants);
    const stored = gate.getRequest(grant.requestId);
    const roll = rng();
    let kind = stored.kind;
    let params = structuredClone(stored.params);
    let amountMinor = stored.amountMinor;
    let grantId = grant.grantId;

    if (roll < 0.12) amountMinor += 1 + Math.floor(rng() * 1_000);
    else if (roll < 0.24) params.tag = params.tag + 1;
    else if (roll < 0.32) grantId = "forged-grant";
    else if (roll < 0.38) kind = kind === "payment.charge" ? "payment.refund" : "payment.charge";

    failNext = rng() < 0.08;
    try {
      await gate.execute({ requestId: stored.requestId, grantId, kind, params, amountMinor, currency: "USD", actor: pick(rng, AGENTS) });
    } catch (error) {
      assert.ok(error instanceof GateError, "execution failures must be typed gate errors");
    }
  };

  return { rng, gate, calls, requests, grants, issuedGrants, doRequest, doApprove, doExecute, steps };
}

function assertInvariants(state, label) {
  const { gate, calls, issuedGrants } = state;
  const ledger = gate.ledger();

  assert.equal(calls.length, ledger.length, `${label}: every authorised effect produced exactly one provider call`);

  for (const entry of ledger) {
    assert.ok(issuedGrants.has(entry.grantId), `${label}: effect ${entry.kind} has no human-issued grant`);
    assert.ok(HUMANS.has(entry.approvedBy), `${label}: effect ${entry.kind} approved by non-human ${entry.approvedBy}`);
    const grant = gate.getGrant(entry.grantId);
    assert.ok(grant, `${label}: ledger references a missing grant`);
    assert.equal(grant.requestId, entry.requestId, `${label}: grant bound to a different request`);
    assert.ok(["money", "external"].includes(entry.effect), `${label}: unexpected effect class ${entry.effect}`);
  }

  const moneyAuthorised = ledger
    .filter((entry) => entry.effect === "money")
    .reduce((sum, entry) => sum + entry.amountMinor, 0);
  assert.equal(gate.authorisedMinor("USD"), moneyAuthorised, `${label}: accounting drifted from the ledger`);
  assert.ok(gate.authorisedMinor("USD") <= BUDGET_USD, `${label}: budget exceeded`);

  const requestById = new Map(state.requests.map((request) => [request.requestId, request]));
  for (const entry of ledger) {
    const request = requestById.get(entry.requestId);
    assert.ok(request, `${label}: executed a request that was never raised`);
    assert.equal(entry.kind, request.kind, `${label}: executed a different kind than requested`);
    if (request.amountMinor > 0) {
      assert.equal(entry.amountMinor, request.amountMinor, `${label}: executed a different amount than approved`);
    }
  }
}

for (const seed of [1, 7, 42, 1337, 90210]) {
  test(`randomised run (seed ${seed}) never spends or acts without a human approval`, async () => {
    const state = buildRun(seed, 220);
    for (let step = 0; step < state.steps; step += 1) {
      const roll = state.rng();
      if (roll < 0.34) state.doRequest();
      else if (roll < 0.64) state.doApprove();
      else if (roll < 0.97) await state.doExecute();
      else state.doRequest();
      assertInvariants(state, `seed ${seed} step ${step}`);
    }
    assertInvariants(state, `seed ${seed} final`);
  });
}

test("randomised runs produce a non-trivial number of authorised effects", async () => {
  const state = buildRun(2024, 220);
  for (let step = 0; step < state.steps; step += 1) {
    const roll = state.rng();
    if (roll < 0.34) state.doRequest();
    else if (roll < 0.64) state.doApprove();
    else await state.doExecute();
  }
  assert.ok(state.calls.length > 0, "the generator must exercise the happy path, otherwise the invariant is vacuous");
  assert.ok(state.calls.length < state.requests.length, "the generator must also exercise denials");
});

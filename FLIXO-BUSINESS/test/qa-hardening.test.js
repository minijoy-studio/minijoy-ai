/**
 * Independent QA suite added by the B (review/testing) agent.
 *
 * It targets gaps found while auditing the gate:
 *   - misconfiguration that silently disables a guarantee (NaN budget, NaN TTL)
 *   - error types leaking across the API boundary
 *   - coverage gaps: per-currency budgets, TTL boundaries, revoke edge cases,
 *     fingerprint stability, ledger immutability, and a full end-to-end flow.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { ApprovalGate, GateError } from "../src/approval-gate.js";
import { createBusinessRuntime } from "../src/runtime.js";

const OWNER = { id: "owner-1", role: "owner" };
const FINANCE = { id: "finance-1", role: "finance_lead" };

function makeGate(overrides = {}) {
  const calls = [];
  const { gate } = createBusinessRuntime({
    budgets: { USD: 10_000, KGS: 1_000_000 },
    approvers: [OWNER, FINANCE],
    transport: async (request) => {
      calls.push(request);
      return { ok: true, provider: request.provider };
    },
    ...overrides,
  });
  return { gate, calls };
}

const gateError = (code) => (error) => {
  assert.ok(error instanceof GateError, `expected GateError, got ${error?.name}: ${error?.message}`);
  assert.equal(error.code, code, `expected ${code}, got ${error.code}`);
  return true;
};

const syncThrows = (fn, code) => assert.throws(fn, gateError(code));
const asyncRejects = (promise, code) => assert.rejects(promise, gateError(code));

test("QA: a NaN budget is rejected instead of silently disabling the cap", () => {
  syncThrows(() => makeGate({ budgets: { USD: NaN } }), "CONFIG_INVALID");
});

test("QA: non-integer or negative budgets are rejected", () => {
  for (const bad of [NaN, Infinity, -Infinity, 100.5, -1, "1000", null, undefined]) {
    syncThrows(() => makeGate({ budgets: { USD: bad } }), "CONFIG_INVALID");
  }
});

test("QA: budget currency keys must be uppercase ISO-4217 codes", () => {
  syncThrows(() => makeGate({ budgets: { usd: 100 } }), "CONFIG_INVALID");
  syncThrows(() => makeGate({ budgets: { US: 100 } }), "CONFIG_INVALID");
  syncThrows(() => makeGate({ budgets: { "": 100 } }), "CONFIG_INVALID");
});

test("QA: a NaN or non-positive TTL is rejected instead of disabling expiry", () => {
  for (const bad of [NaN, 0, -1, 1.5, Infinity]) {
    syncThrows(() => makeGate({ grantTtlMs: bad }), "CONFIG_INVALID");
    syncThrows(() => makeGate({ requestTtlMs: bad }), "CONFIG_INVALID");
  }
});

test("QA: now must be a function", () => {
  syncThrows(() => makeGate({ now: 123 }), "CONFIG_INVALID");
});

test("QA: non-cloneable params raise a typed gate error, not a DOMException", () => {
  const { gate } = makeGate();
  syncThrows(() => gate.requestApproval({ kind: "external.send_message", params: { fn: () => 1 }, requestedBy: "agent-x" }), "PARAMS_INVALID");
  syncThrows(() => gate.requestApproval({ kind: "external.send_message", params: { s: Symbol("x") }, requestedBy: "agent-x" }), "PARAMS_INVALID");
});

test("QA: budgets are tracked independently per currency", async () => {
  const { gate } = makeGate({ budgets: { USD: 1_000, KGS: 1_000_000 } });

  const usd = gate.requestApproval({ kind: "payment.charge", amountMinor: 1_000, currency: "USD", requestedBy: "agent-a" });
  const usdGrant = gate.approve(usd.requestId, { approverId: OWNER.id });
  await gate.execute({ requestId: usd.requestId, grantId: usdGrant.grantId, kind: "payment.charge", amountMinor: 1_000, currency: "USD" });

  const kgs = gate.requestApproval({ kind: "payment.charge", amountMinor: 500_000, currency: "KGS", requestedBy: "agent-a" });
  const kgsGrant = gate.approve(kgs.requestId, { approverId: OWNER.id });
  await gate.execute({ requestId: kgs.requestId, grantId: kgsGrant.grantId, kind: "payment.charge", amountMinor: 500_000, currency: "KGS" });

  assert.equal(gate.authorisedMinor("USD"), 1_000);
  assert.equal(gate.authorisedMinor("KGS"), 500_000);
});

test("QA: a zero budget is a valid configuration that blocks all spending", async () => {
  const { gate, calls } = makeGate({ budgets: { USD: 0 } });
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 1, currency: "USD", requestedBy: "agent-a" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  await asyncRejects(gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "payment.charge", amountMinor: 1, currency: "USD" }), "BUDGET_EXCEEDED");
  assert.equal(calls.length, 0);
  assert.equal(gate.authorisedMinor("USD"), 0);
});

test("QA: param key order does not change what was approved", async () => {
  const { gate, calls } = makeGate();
  const request = gate.requestApproval({
    kind: "external.publish",
    params: { a: 1, b: { c: 2, d: 3 } },
    requestedBy: "agent-growth",
  });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  await gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "external.publish", params: { b: { d: 3, c: 2 }, a: 1 } });
  assert.equal(calls.length, 1);
});

test("QA: unicode parameters survive approval and reach the provider intact", async () => {
  const { gate, calls } = makeGate();
  const params = { to: "клиент@пример.кыргыз", body: "Ваш ролик готов 🎬" };
  const request = gate.requestApproval({ kind: "external.send_message", params, requestedBy: "agent-support" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  await gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "external.send_message", params });
  assert.equal(calls[0].payload.body, "Ваш ролик готов 🎬");
});

test("QA: revoke rejects an unknown grant and an unregistered approver", () => {
  const { gate } = makeGate();
  syncThrows(() => gate.revoke("nope", { approverId: OWNER.id }), "GRANT_UNKNOWN");
  syncThrows(() => gate.revoke("nope", { approverId: "stranger" }), "APPROVER_UNKNOWN");

  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 10, currency: "USD", requestedBy: "agent-a" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  syncThrows(() => gate.revoke(grant.grantId, {}), "APPROVER_UNKNOWN");
});

test("QA: a consumed grant cannot be revoked", async () => {
  const { gate } = makeGate();
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 10, currency: "USD", requestedBy: "agent-a" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  await gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "payment.charge", amountMinor: 10, currency: "USD" });
  syncThrows(() => gate.revoke(grant.grantId, { approverId: OWNER.id }), "GRANT_CONSUMED");
});

test("QA: unknown lookups return undefined rather than throwing", () => {
  const { gate } = makeGate();
  assert.equal(gate.getRequest("missing"), undefined);
  assert.equal(gate.getGrant("missing"), undefined);
  assert.deepEqual(gate.pendingRequests(), []);
  assert.deepEqual(gate.ledger(), []);
});

test("QA: pendingRequests lists only unapproved requests", () => {
  const { gate } = makeGate();
  const first = gate.requestApproval({ kind: "external.publish", requestedBy: "agent-a" });
  const second = gate.requestApproval({ kind: "external.publish", requestedBy: "agent-b" });
  gate.approve(first.requestId, { approverId: OWNER.id });

  const pending = gate.pendingRequests();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].requestId, second.requestId);
});

test("QA: request expiry is inclusive at the TTL boundary", () => {
  let clock = 0;
  const { gate } = makeGate({ now: () => clock, requestTtlMs: 1_000 });
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 10, currency: "USD", requestedBy: "agent-a" });

  clock = 999;
  assert.ok(gate.approve(request.requestId, { approverId: OWNER.id }));

  let other = 0;
  const { gate: gate2 } = makeGate({ now: () => other, requestTtlMs: 1_000 });
  const second = gate2.requestApproval({ kind: "payment.charge", amountMinor: 10, currency: "USD", requestedBy: "agent-a" });
  other = 1_000;
  syncThrows(() => gate2.approve(second.requestId, { approverId: OWNER.id }), "REQUEST_EXPIRED");
});

test("QA: ledger entries are frozen copies and the ledger cannot be mutated through them", async () => {
  const { gate } = makeGate();
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 10, currency: "USD", requestedBy: "agent-a" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  await gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "payment.charge", amountMinor: 10, currency: "USD" });

  const snapshot = gate.ledger();
  assert.equal(snapshot.length, 1);
  assert.ok(Object.isFrozen(snapshot[0]));
  assert.throws(() => { snapshot[0].status = "hacked"; }, TypeError);
  assert.notEqual(snapshot, gate.ledger(), "each call must return a fresh array");
  assert.equal(gate.ledger()[0].status, "settled");
});

test("QA: money amounts must stay integers at execution time too", async () => {
  const { gate } = makeGate();
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 500, currency: "USD", requestedBy: "agent-a" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  await asyncRejects(gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "payment.charge", amountMinor: 500.5, currency: "USD" }), "AMOUNT_INVALID");
});

test("QA: a non-money action cannot smuggle an amount through execution", async () => {
  const { gate } = makeGate();
  const request = gate.requestApproval({ kind: "external.publish", params: { postId: "p1" }, requestedBy: "agent-growth" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  await asyncRejects(
    gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "external.publish", params: { postId: "p1" }, amountMinor: 100, currency: "USD" }),
    "AMOUNT_UNEXPECTED",
  );
});

test("QA: requesting an amount on a non-money action is rejected", () => {
  const { gate } = makeGate();
  syncThrows(() => gate.requestApproval({ kind: "external.publish", amountMinor: 100, currency: "USD", requestedBy: "agent-growth" }), "AMOUNT_UNEXPECTED");
});

test("QA: requestedBy must be a non-empty string", () => {
  const { gate } = makeGate();
  for (const bad of ["", null, undefined, 42, {}]) {
    syncThrows(() => gate.requestApproval({ kind: "external.publish", requestedBy: bad }), "REQUESTER_INVALID");
  }
});

test("QA: end-to-end flow records one settled effect and blocks a replay", async () => {
  const { gate, calls } = makeGate();
  const request = gate.requestApproval({
    kind: "provider.purchase",
    params: { sku: "pixverse-credits-100" },
    amountMinor: 2_000,
    currency: "USD",
    requestedBy: "agent-video",
    purpose: "top up generation credits",
  });
  assert.equal(request.status, "pending");
  assert.equal(calls.length, 0);

  const grant = gate.approve(request.requestId, { approverId: FINANCE.id, reason: "approved in weekly review" });
  assert.equal(grant.status, "active");
  assert.equal(grant.approvedBy, FINANCE.id);

  const outcome = await gate.execute({
    requestId: request.requestId,
    grantId: grant.grantId,
    kind: "provider.purchase",
    params: { sku: "pixverse-credits-100" },
    amountMinor: 2_000,
    currency: "USD",
    actor: "agent-video",
  });

  assert.equal(outcome.ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    provider: "purchaseCredits",
    payload: { sku: "pixverse-credits-100", amountMinor: 2_000, currency: "USD", approvedBy: FINANCE.id },
  });

  const ledger = gate.ledger();
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].effect, "money");
  assert.equal(ledger[0].status, "settled");
  assert.equal(ledger[0].approvedBy, FINANCE.id);
  assert.equal(ledger[0].actor, "agent-video");
  assert.equal(gate.authorisedMinor("USD"), 2_000);

  await asyncRejects(
    gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "provider.purchase", params: { sku: "pixverse-credits-100" }, amountMinor: 2_000, currency: "USD" }),
    "GRANT_CONSUMED",
  );
  assert.equal(calls.length, 1);
});

test("QA: the runtime exposes the gate only, never the transport or providers", () => {
  const runtime = createBusinessRuntime({ budgets: { USD: 1 }, approvers: [OWNER], transport: async () => ({}) });
  assert.deepEqual(Object.keys(runtime), ["gate"]);
  assert.equal(runtime.providers, undefined);
  assert.equal(runtime.transport, undefined);
});

test("QA: the gate can be constructed directly for partial provider sets", () => {
  const gate = new ApprovalGate({ providers: {}, budgets: { USD: 10 } });
  assert.ok(gate instanceof ApprovalGate);
  syncThrows(() => gate.requestApproval({ kind: "payment.charge", amountMinor: 5, currency: "EUR", requestedBy: "a" }), "BUDGET_UNKNOWN");
});

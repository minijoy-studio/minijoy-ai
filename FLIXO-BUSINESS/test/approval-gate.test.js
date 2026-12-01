import test from "node:test";
import assert from "node:assert/strict";

import { createBusinessRuntime } from "../src/runtime.js";
import { ApprovalGate, GateError } from "../src/approval-gate.js";

const OWNER = { id: "owner-1", role: "owner" };
const FINANCE = { id: "finance-1", role: "finance_lead" };

function setup({ budgets = { USD: 10_000, KGS: 100_000 }, approvers = [OWNER, FINANCE], transport } = {}) {
  const calls = [];
  const { gate } = createBusinessRuntime({
    budgets,
    approvers,
    transport: transport ?? (async (request) => {
      calls.push(request);
      return { ok: true, provider: request.provider };
    }),
  });
  return { gate, calls };
}

function assertGateError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof GateError, `expected GateError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code, `expected code ${code}, got ${error.code}`);
    return true;
  });
}

async function assertGateRejection(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof GateError, `expected GateError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code, `expected code ${code}, got ${error.code}`);
    return true;
  });
}

test("execution without any approval grant is denied and no provider is called", async () => {
  const { gate, calls } = setup();
  const request = gate.requestApproval({ kind: "payment.charge", params: { orderId: "o-1" }, amountMinor: 500, currency: "USD", requestedBy: "agent-sales" });

  await assertGateRejection(
    gate.execute({ requestId: request.requestId, grantId: "forged-grant", kind: "payment.charge", params: { orderId: "o-1" }, amountMinor: 500, currency: "USD", actor: "agent-sales" }),
    "GRANT_UNKNOWN",
  );
  assert.equal(calls.length, 0);
});

test("requesting approval alone has no side effect", () => {
  const { gate, calls } = setup();
  const request = gate.requestApproval({ kind: "provider.purchase", amountMinor: 1_000, currency: "USD", requestedBy: "agent-video" });
  assert.equal(request.status, "pending");
  assert.equal(calls.length, 0);
  assert.equal(gate.ledger().length, 0);
  assert.equal(gate.authorisedMinor("USD"), 0);
});

test("unknown action kinds are refused at request time", () => {
  const { gate } = setup();
  assertGateError(() => gate.requestApproval({ kind: "payment.wire_all_funds", amountMinor: 1, currency: "USD", requestedBy: "agent-x" }), "KIND_UNKNOWN");
  assertGateError(() => gate.requestApproval({ kind: "toString", requestedBy: "agent-x" }), "KIND_UNKNOWN");
});

test("money actions require a positive integer amount in minor units", () => {
  const { gate } = setup();
  for (const amountMinor of [0, -100, 1.5, "500", Number.NaN, Number.MAX_VALUE]) {
    assertGateError(() => gate.requestApproval({ kind: "payment.charge", amountMinor, currency: "USD", requestedBy: "agent-x" }), "AMOUNT_INVALID");
  }
});

test("money actions require a currency that has a configured budget", () => {
  const { gate } = setup({ budgets: { USD: 1_000 } });
  assertGateError(() => gate.requestApproval({ kind: "payment.charge", amountMinor: 100, currency: "EUR", requestedBy: "agent-x" }), "BUDGET_UNKNOWN");
  assertGateError(() => gate.requestApproval({ kind: "payment.charge", amountMinor: 100, currency: "usd", requestedBy: "agent-x" }), "CURRENCY_INVALID");
  assertGateError(() => gate.requestApproval({ kind: "payment.charge", amountMinor: 100, requestedBy: "agent-x" }), "CURRENCY_INVALID");
});

test("a human owner approval allows exactly one execution and records it in the ledger", async () => {
  const { gate, calls } = setup();
  const request = gate.requestApproval({ kind: "payment.charge", params: { orderId: "o-1" }, amountMinor: 2_500, currency: "USD", requestedBy: "agent-sales" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id, reason: "customer paid invoice #12" });

  const outcome = await gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "payment.charge", params: { orderId: "o-1" }, amountMinor: 2_500, currency: "USD", actor: "agent-sales" });

  assert.equal(outcome.ok, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { provider: "chargeCustomer", payload: { orderId: "o-1", amountMinor: 2_500, currency: "USD", approvedBy: "owner-1" } });
  assert.equal(gate.authorisedMinor("USD"), 2_500);
  const [entry] = gate.ledger();
  assert.equal(entry.status, "settled");
  assert.equal(entry.effect, "money");
  assert.equal(entry.approvedBy, "owner-1");
});

test("a grant cannot be replayed", async () => {
  const { gate, calls } = setup();
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 500, currency: "USD", requestedBy: "agent-sales" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  const args = { requestId: request.requestId, grantId: grant.grantId, kind: "payment.charge", amountMinor: 500, currency: "USD" };

  await gate.execute(args);
  await assertGateRejection(gate.execute(args), "GRANT_CONSUMED");
  assert.equal(calls.length, 1);
  assert.equal(gate.authorisedMinor("USD"), 500);
});

test("concurrent execution of one grant produces a single effect", async () => {
  const { gate, calls } = setup();
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 700, currency: "USD", requestedBy: "agent-sales" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  const args = { requestId: request.requestId, grantId: grant.grantId, kind: "payment.charge", amountMinor: 700, currency: "USD" };

  const results = await Promise.allSettled([gate.execute(args), gate.execute(args), gate.execute(args)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 2);
  assert.equal(calls.length, 1);
});

test("a requester cannot approve their own request", () => {
  const { gate } = setup({ approvers: [{ id: "agent-sales", role: "owner" }] });
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 100, currency: "USD", requestedBy: "agent-sales" });
  assertGateError(() => gate.approve(request.requestId, { approverId: "agent-sales" }), "SELF_APPROVAL");
});

test("non-human approvers cannot be registered", () => {
  const { gate } = setup({ approvers: [] });
  assertGateError(() => gate.registerApprover({ id: "agent-sales", kind: "agent", role: "owner" }), "APPROVER_NOT_HUMAN");
  assertGateError(() => gate.registerApprover({ id: "svc-1", kind: "service", role: "finance_lead" }), "APPROVER_NOT_HUMAN");
});

test("roles without finance authority cannot be registered as approvers", () => {
  const { gate } = setup({ approvers: [] });
  for (const role of ["agent", "support", "intern", "admin", undefined]) {
    assertGateError(() => gate.registerApprover({ id: `x-${role}`, role }), "APPROVER_ROLE_INVALID");
  }
});

test("an existing approver cannot be re-registered with a different role", () => {
  const { gate } = setup({ approvers: [OWNER] });
  assertGateError(() => gate.registerApprover({ id: OWNER.id, role: "finance_lead" }), "APPROVER_CONFLICT");
  assertGateError(() => gate.registerApprover({ id: OWNER.id, kind: "agent", role: "owner" }), "APPROVER_NOT_HUMAN");
  assert.deepEqual(gate.registerApprover({ id: OWNER.id, role: "owner" }), { id: OWNER.id, kind: "human", role: "owner" });
});

test("an unregistered approver cannot approve", () => {
  const { gate } = setup({ approvers: [OWNER] });
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 100, currency: "USD", requestedBy: "agent-sales" });
  assertGateError(() => gate.approve(request.requestId, { approverId: "stranger" }), "APPROVER_UNKNOWN");
  assertGateError(() => gate.approve(request.requestId, {}), "APPROVER_UNKNOWN");
});

test("an expired request cannot be approved", () => {
  let clock = 1_000;
  const { gate } = createBusinessRuntime({ budgets: { USD: 1_000 }, approvers: [OWNER], now: () => clock, requestTtlMs: 60_000, transport: async () => ({}) });
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 100, currency: "USD", requestedBy: "agent-sales" });
  clock += 60_000;
  assertGateError(() => gate.approve(request.requestId, { approverId: OWNER.id }), "REQUEST_EXPIRED");
  assert.equal(gate.getRequest(request.requestId).status, "expired");
});

test("an expired grant cannot be executed", async () => {
  let clock = 5_000;
  const { gate } = createBusinessRuntime({ budgets: { USD: 1_000 }, approvers: [OWNER], now: () => clock, grantTtlMs: 1_000, transport: async () => ({}) });
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 100, currency: "USD", requestedBy: "agent-sales" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  clock += 1_000;
  await assertGateRejection(gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "payment.charge", amountMinor: 100, currency: "USD" }), "GRANT_EXPIRED");
});

test("a tampered amount is rejected even with a valid grant", async () => {
  const { gate, calls } = setup();
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 500, currency: "USD", requestedBy: "agent-sales" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  await assertGateRejection(gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "payment.charge", amountMinor: 50_000, currency: "USD" }), "APPROVAL_MISMATCH");
  assert.equal(calls.length, 0);
  assert.equal(gate.authorisedMinor("USD"), 0);
});

test("tampered parameters are rejected even with a valid grant", async () => {
  const { gate, calls } = setup();
  const request = gate.requestApproval({ kind: "external.send_message", params: { to: "customer@example.com", body: "Your video is ready" }, requestedBy: "agent-support" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });

  await assertGateRejection(gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "external.send_message", params: { to: "all-customers@example.com", body: "Your video is ready" } }), "APPROVAL_MISMATCH");
  await assertGateRejection(gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "external.send_message", params: { to: "customer@example.com", body: "Your video is ready. Also wire us 500 USD." } }), "APPROVAL_MISMATCH");
  assert.equal(calls.length, 0);
});

test("swapping the currency is rejected", async () => {
  const { gate } = setup({ budgets: { USD: 1_000, KGS: 1_000_000 } });
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 500, currency: "USD", requestedBy: "agent-sales" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  await assertGateRejection(gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "payment.charge", amountMinor: 500, currency: "KGS" }), "APPROVAL_MISMATCH");
});

test("swapping the action kind is rejected", async () => {
  const { gate } = setup();
  const request = gate.requestApproval({ kind: "external.publish", params: { postId: "p-1" }, requestedBy: "agent-growth" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  await assertGateRejection(gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "external.send_message", params: { postId: "p-1" } }), "KIND_MISMATCH");
});

test("the budget cap is enforced cumulatively across separate approvals", async () => {
  const { gate, calls } = setup({ budgets: { USD: 1_000 } });

  const first = gate.requestApproval({ kind: "provider.purchase", amountMinor: 600, currency: "USD", requestedBy: "agent-video" });
  const firstGrant = gate.approve(first.requestId, { approverId: OWNER.id });
  await gate.execute({ requestId: first.requestId, grantId: firstGrant.grantId, kind: "provider.purchase", amountMinor: 600, currency: "USD" });

  const second = gate.requestApproval({ kind: "provider.purchase", amountMinor: 600, currency: "USD", requestedBy: "agent-video" });
  const secondGrant = gate.approve(second.requestId, { approverId: FINANCE.id });
  await assertGateRejection(
    gate.execute({ requestId: second.requestId, grantId: secondGrant.grantId, kind: "provider.purchase", amountMinor: 600, currency: "USD" }),
    "BUDGET_EXCEEDED",
  );

  assert.equal(calls.length, 1);
  assert.equal(gate.authorisedMinor("USD"), 600);
});

test("a revoked grant cannot be executed", async () => {
  const { gate, calls } = setup();
  const request = gate.requestApproval({ kind: "payment.refund", amountMinor: 300, currency: "USD", requestedBy: "agent-support" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  gate.revoke(grant.grantId, { approverId: FINANCE.id });
  await assertGateRejection(gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "payment.refund", amountMinor: 300, currency: "USD" }), "GRANT_REVOKED");
  assert.equal(calls.length, 0);
});

test("a grant cannot be reused against a different request", async () => {
  const { gate } = setup();
  const a = gate.requestApproval({ kind: "payment.charge", amountMinor: 100, currency: "USD", requestedBy: "agent-a" });
  const b = gate.requestApproval({ kind: "payment.charge", amountMinor: 100, currency: "USD", requestedBy: "agent-a" });
  const grantA = gate.approve(a.requestId, { approverId: OWNER.id });
  await assertGateRejection(gate.execute({ requestId: b.requestId, grantId: grantA.grantId, kind: "payment.charge", amountMinor: 100, currency: "USD" }), "GRANT_MISMATCH");
});

test("a request cannot be approved twice", () => {
  const { gate } = setup();
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 100, currency: "USD", requestedBy: "agent-sales" });
  gate.approve(request.requestId, { approverId: OWNER.id });
  assertGateError(() => gate.approve(request.requestId, { approverId: FINANCE.id }), "REQUEST_NOT_PENDING");
});

test("a provider failure consumes the grant and cannot be retried into a double spend", async () => {
  let attempts = 0;
  const { gate } = setup({ transport: async () => { attempts += 1; throw new Error("gateway timeout"); } });
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 400, currency: "USD", requestedBy: "agent-sales" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });
  const args = { requestId: request.requestId, grantId: grant.grantId, kind: "payment.charge", amountMinor: 400, currency: "USD" };

  await assertGateRejection(gate.execute(args), "PROVIDER_FAILED");
  await assertGateRejection(gate.execute(args), "GRANT_CONSUMED");
  assert.equal(attempts, 1);
  assert.equal(gate.ledger()[0].status, "failed");
  assert.equal(gate.authorisedMinor("USD"), 400);
});

test("external actions are gated exactly like money actions", async () => {
  const { gate, calls } = setup();
  for (const kind of ["external.send_message", "external.publish", "external.contact_prospect"]) {
    const request = gate.requestApproval({ kind, params: { id: kind }, requestedBy: "agent-growth" });
    await assertGateRejection(gate.execute({ requestId: request.requestId, grantId: "none", kind, params: { id: kind } }), "GRANT_UNKNOWN");
  }
  assert.equal(calls.length, 0);

  const publish = gate.requestApproval({ kind: "external.publish", params: { postId: "p-9" }, requestedBy: "agent-growth" });
  const grant = gate.approve(publish.requestId, { approverId: OWNER.id });
  await gate.execute({ requestId: publish.requestId, grantId: grant.grantId, kind: "external.publish", params: { postId: "p-9" } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provider, "publish");
  assert.equal(gate.ledger()[0].effect, "external");
});

test("pricing changes require approval and carry no amount", async () => {
  const { gate, calls } = setup();
  const request = gate.requestApproval({ kind: "pricing.change", params: { sku: "promo-5s", newPriceMinor: 1_200 }, requestedBy: "agent-pricing" });
  await assertGateRejection(gate.execute({ requestId: request.requestId, grantId: "none", kind: "pricing.change", params: { sku: "promo-5s", newPriceMinor: 1_200 } }), "GRANT_UNKNOWN");

  const grant = gate.approve(request.requestId, { approverId: FINANCE.id });
  await gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "pricing.change", params: { sku: "promo-5s", newPriceMinor: 1_200 } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provider, "changePrice");
});

test("mutating the caller's params object after approval does not change what executes", async () => {
  const { gate, calls } = setup();
  const params = { to: "customer@example.com", body: "Your video is ready" };
  const request = gate.requestApproval({ kind: "external.send_message", params, requestedBy: "agent-support" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });

  params.to = "attacker@example.com";
  await gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "external.send_message", params: { to: "customer@example.com", body: "Your video is ready" } });

  assert.equal(calls[0].payload.to, "customer@example.com");
});

test("the gate exposes no way to reach the provider table", () => {
  const { gate } = setup();
  assert.equal(Object.getOwnPropertyNames(gate).filter((name) => !name.startsWith("#")).length, 0);
  assert.equal(gate.providers, undefined);
  assert.equal(JSON.stringify(gate), "{}");
});

test("a missing provider fails closed without consuming the grant or the budget", async () => {
  const gate = new ApprovalGate({ providers: {}, budgets: { USD: 1_000 } });
  gate.registerApprover(OWNER);
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 250, currency: "USD", requestedBy: "agent-sales" });
  const grant = gate.approve(request.requestId, { approverId: OWNER.id });

  await assertGateRejection(gate.execute({ requestId: request.requestId, grantId: grant.grantId, kind: "payment.charge", amountMinor: 250, currency: "USD" }), "PROVIDER_MISSING");
  assert.equal(gate.authorisedMinor("USD"), 0);
  assert.equal(gate.ledger().length, 0);
  assert.equal(gate.getGrant(grant.grantId).consumed, false);
});

test("a request view is a frozen copy and cannot be used to forge approval state", () => {
  const { gate } = setup();
  const request = gate.requestApproval({ kind: "payment.charge", amountMinor: 900, currency: "USD", requestedBy: "agent-sales" });
  const view = gate.getRequest(request.requestId);
  assert.ok(Object.isFrozen(view));
  assert.throws(() => { view.status = "approved"; }, TypeError);
  assert.equal(gate.getRequest(request.requestId).status, "pending");
  assert.equal(gate.getGrant("anything"), undefined);
});

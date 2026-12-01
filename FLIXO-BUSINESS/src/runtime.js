/**
 * Composition root. This is the only module allowed to wire real providers into
 * the gate, and it returns the gate alone: the provider table stays captured in
 * the gate's private field so callers cannot reach it directly.
 */

import { ApprovalGate } from "./approval-gate.js";
import { createProviders } from "./providers.js";

export function createBusinessRuntime({ transport, budgets, approvers = [], now, requestTtlMs, grantTtlMs }) {
  const gate = new ApprovalGate({
    providers: createProviders(transport),
    budgets,
    now,
    requestTtlMs,
    grantTtlMs,
  });
  for (const approver of approvers) gate.registerApprover(approver);
  return { gate };
}

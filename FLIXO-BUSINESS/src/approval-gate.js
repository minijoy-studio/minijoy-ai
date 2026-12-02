/**
 * ApprovalGate is the single choke point for money movement and external action.
 *
 * Lifecycle:
 *   1. requestApproval()  records an intent. No side effect.
 *   2. approve()          a registered human grants exactly one execution of
 *                         that intent, bound to a hash of its exact contents.
 *   3. execute()          consumes the grant and only then invokes the provider.
 *
 * Properties the design is meant to guarantee:
 *   - Deny by default: no grant means no provider call.
 *   - Human only: the requester cannot approve their own request, and only
 *     registered humans with finance authority can approve.
 *   - Single use: a grant is consumed before the provider runs, so replays,
 *     retries and concurrent calls cannot double-spend.
 *   - Exact binding: amount, currency, kind and parameters are hashed into the
 *     grant. Any drift between approval and execution is rejected.
 *   - Capped: cumulative authorised spend per currency cannot exceed budget.
 *   - Providers are private: they are captured in a #private field and are
 *     never returned, so the only way to reach them is through execute().
 */

import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { actionSpec, EXTERNAL, MONEY } from "./action-kinds.js";

export const APPROVER_ROLES = Object.freeze(["owner", "finance_lead"]);
const HUMAN = "human";

export class GateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "GateError";
    this.code = code;
  }
}

function stableStringify(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

function fingerprint({ kind, params, amountMinor, currency }) {
  const material = stableStringify({ kind, params: params ?? {}, amountMinor, currency: currency ?? null });
  return createHash("sha256").update(material).digest();
}

function deny(code, message) {
  throw new GateError(code, message);
}

function requirePositiveTtl(name, value) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    deny("CONFIG_INVALID", `${name} must be a positive integer of milliseconds, got ${String(value)}`);
  }
  return value;
}

export class ApprovalGate {
  #now;
  #providers;
  #budgets;
  #requestTtlMs;
  #grantTtlMs;
  #approvers = new Map();
  #requests = new Map();
  #grants = new Map();
  #authorised = new Map();
  #ledger = [];

  constructor({ providers, budgets, now = () => Date.now(), requestTtlMs = 15 * 60_000, grantTtlMs = 5 * 60_000 } = {}) {
    if (!providers || typeof providers !== "object") deny("CONFIG_INVALID", "providers are required");
    if (!budgets || typeof budgets !== "object") deny("CONFIG_INVALID", "budgets are required");
    if (typeof now !== "function") deny("CONFIG_INVALID", "now must be a function returning epoch milliseconds");

    // A budget of NaN silently disables the cap (every comparison with NaN is
    // false), so misconfiguration must fail loudly rather than fail open.
    this.#budgets = new Map();
    for (const [currency, limit] of Object.entries(budgets)) {
      if (!/^[A-Z]{3}$/.test(currency)) {
        deny("CONFIG_INVALID", `budget currency "${currency}" must be an uppercase ISO-4217 code`);
      }
      if (!Number.isSafeInteger(limit) || limit < 0) {
        deny("CONFIG_INVALID", `budget for ${currency} must be a non-negative integer of minor units, got ${String(limit)}`);
      }
      this.#budgets.set(currency, limit);
    }

    this.#providers = providers;
    this.#now = now;
    this.#requestTtlMs = requirePositiveTtl("requestTtlMs", requestTtlMs);
    this.#grantTtlMs = requirePositiveTtl("grantTtlMs", grantTtlMs);
  }

  registerApprover({ id, kind = HUMAN, role }) {
    if (typeof id !== "string" || id.length === 0) deny("APPROVER_INVALID", "approver id is required");
    if (kind !== HUMAN) deny("APPROVER_NOT_HUMAN", `approver "${id}" is not a human`);
    if (!APPROVER_ROLES.includes(role)) deny("APPROVER_ROLE_INVALID", `role "${role}" has no approval authority`);
    const existing = this.#approvers.get(id);
    if (existing && (existing.kind !== kind || existing.role !== role)) {
      deny("APPROVER_CONFLICT", `approver "${id}" is already registered with a different profile`);
    }
    this.#approvers.set(id, Object.freeze({ id, kind, role }));
    return { id, kind, role };
  }

  requestApproval({ kind, params = {}, amountMinor = 0, currency, requestedBy, purpose = "" }) {
    const spec = actionSpec(kind);
    if (!spec) deny("KIND_UNKNOWN", `unknown action kind "${kind}"`);
    if (typeof requestedBy !== "string" || requestedBy.length === 0) deny("REQUESTER_INVALID", "requestedBy is required");

    const amount = this.#normaliseAmount(spec, amountMinor, currency);
    const moneyCurrency = amount > 0 ? currency : null;
    const requestId = randomUUID();
    const createdAt = this.#now();

    let snapshot;
    try {
      snapshot = structuredClone(params);
    } catch {
      deny("PARAMS_INVALID", "params must be structured-cloneable data (no functions, symbols or class instances)");
    }

    this.#requests.set(requestId, {
      requestId,
      kind,
      params: snapshot,
      amountMinor: amount,
      currency: moneyCurrency,
      requestedBy,
      purpose,
      fingerprint: fingerprint({ kind, params, amountMinor: amount, currency: moneyCurrency }).toString("hex"),
      status: "pending",
      createdAt,
      expiresAt: createdAt + this.#requestTtlMs,
    });

    return Object.freeze({
      requestId,
      kind,
      effect: spec.effect,
      amountMinor: amount,
      currency: moneyCurrency,
      status: "pending",
      expiresAt: createdAt + this.#requestTtlMs,
    });
  }

  approve(requestId, { approverId, reason = "" } = {}) {
    const request = this.#requests.get(requestId);
    if (!request) deny("REQUEST_UNKNOWN", `unknown approval request "${requestId}"`);
    if (request.status !== "pending") deny("REQUEST_NOT_PENDING", `request is ${request.status}, not pending`);
    if (this.#now() >= request.expiresAt) {
      request.status = "expired";
      deny("REQUEST_EXPIRED", "approval request has expired");
    }

    const approver = this.#approvers.get(approverId);
    if (!approver) deny("APPROVER_UNKNOWN", `approver "${approverId}" is not registered`);
    if (approver.kind !== HUMAN) deny("APPROVER_NOT_HUMAN", `approver "${approverId}" is not a human`);
    if (approverId === request.requestedBy) deny("SELF_APPROVAL", "the requester cannot approve their own request");

    const createdAt = this.#now();
    const grant = {
      grantId: randomUUID(),
      requestId,
      fingerprint: request.fingerprint,
      approvedBy: approverId,
      role: approver.role,
      reason,
      status: "active",
      consumed: false,
      createdAt,
      expiresAt: createdAt + this.#grantTtlMs,
    };
    this.#grants.set(grant.grantId, grant);
    request.status = "approved";
    return this.#viewGrant(grant);
  }

  async execute({ requestId, grantId, kind, params = {}, amountMinor = 0, currency, actor = "unknown" }) {
    const request = this.#requests.get(requestId);
    if (!request) deny("REQUEST_UNKNOWN", `unknown approval request "${requestId}"`);

    const grant = this.#grants.get(grantId);
    if (!grant) deny("GRANT_UNKNOWN", "no approval grant supplied for this action");
    if (grant.requestId !== requestId) deny("GRANT_MISMATCH", "grant does not belong to this request");
    if (grant.status === "revoked") deny("GRANT_REVOKED", "approval has been revoked");
    if (grant.consumed) deny("GRANT_CONSUMED", "approval has already been used");
    if (this.#now() >= grant.expiresAt) {
      grant.status = "expired";
      deny("GRANT_EXPIRED", "approval has expired");
    }
    if (kind !== request.kind) deny("KIND_MISMATCH", "action kind differs from the approved request");

    const spec = actionSpec(request.kind);
    const amount = this.#normaliseAmount(spec, amountMinor, currency);
    const supplied = fingerprint({ kind, params, amountMinor: amount, currency: amount > 0 ? currency : null });
    const approved = Buffer.from(grant.fingerprint, "hex");
    if (supplied.length !== approved.length || !timingSafeEqual(supplied, approved)) {
      deny("APPROVAL_MISMATCH", "action does not match what was approved");
    }

    if (amount > 0) {
      const budget = this.#budgets.get(request.currency);
      const alreadyAuthorised = this.#authorised.get(request.currency) ?? 0;
      if (alreadyAuthorised + amount > budget) {
        deny("BUDGET_EXCEEDED", `authorising ${amount} would exceed the ${request.currency} budget`);
      }
    }

    const provider = this.#providers[spec.provider];
    if (typeof provider !== "function") deny("PROVIDER_MISSING", `provider "${spec.provider}" is not configured`);

    grant.consumed = true;
    grant.status = "consumed";
    request.status = "executed";
    if (amount > 0) {
      this.#authorised.set(request.currency, (this.#authorised.get(request.currency) ?? 0) + amount);
    }

    const entry = {
      entryId: randomUUID(),
      requestId,
      grantId,
      kind: request.kind,
      effect: spec.effect,
      amountMinor: amount,
      currency: request.currency,
      actor,
      approvedBy: grant.approvedBy,
      status: "authorised",
      at: this.#now(),
    };
    this.#ledger.push(entry);

    try {
      const result = await provider({
        ...structuredClone(request.params),
        amountMinor: amount,
        currency: request.currency,
        approvedBy: grant.approvedBy,
      });
      entry.status = "settled";
      return Object.freeze({ ok: true, result, entry: Object.freeze({ ...entry }) });
    } catch (error) {
      entry.status = "failed";
      entry.error = String(error?.message ?? error);
      throw new GateError("PROVIDER_FAILED", `provider "${spec.provider}" failed: ${entry.error}`);
    }
  }

  revoke(grantId, { approverId } = {}) {
    const approver = this.#approvers.get(approverId);
    if (!approver) deny("APPROVER_UNKNOWN", `approver "${approverId}" is not registered`);
    const grant = this.#grants.get(grantId);
    if (!grant) deny("GRANT_UNKNOWN", `unknown grant "${grantId}"`);
    if (grant.consumed) deny("GRANT_CONSUMED", "approval has already been used");
    grant.status = "revoked";
    return this.#viewGrant(grant);
  }

  getRequest(requestId) {
    const request = this.#requests.get(requestId);
    return request ? Object.freeze({ ...request, params: structuredClone(request.params) }) : undefined;
  }

  getGrant(grantId) {
    const grant = this.#grants.get(grantId);
    return grant ? this.#viewGrant(grant) : undefined;
  }

  authorisedMinor(currency) {
    return this.#authorised.get(currency) ?? 0;
  }

  ledger() {
    return this.#ledger.map((entry) => Object.freeze({ ...entry }));
  }

  pendingRequests() {
    return [...this.#requests.values()]
      .filter((request) => request.status === "pending")
      .map((request) => Object.freeze({ ...request, params: structuredClone(request.params) }));
  }

  #normaliseAmount(spec, amountMinor, currency) {
    if (!spec.amountRequired) {
      if (amountMinor !== 0 && amountMinor !== undefined && amountMinor !== null) {
        deny("AMOUNT_UNEXPECTED", `action kind does not carry an amount`);
      }
      return 0;
    }
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      deny("AMOUNT_INVALID", "amountMinor must be a positive integer of minor units");
    }
    if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) {
      deny("CURRENCY_INVALID", "currency must be an uppercase ISO-4217 code");
    }
    if (!this.#budgets.has(currency)) deny("BUDGET_UNKNOWN", `no budget is configured for ${currency}`);
    return amountMinor;
  }

  #viewGrant(grant) {
    return Object.freeze({
      grantId: grant.grantId,
      requestId: grant.requestId,
      approvedBy: grant.approvedBy,
      role: grant.role,
      status: grant.status,
      consumed: grant.consumed,
      expiresAt: grant.expiresAt,
    });
  }
}

export const EFFECT_CLASSES = Object.freeze({ MONEY, EXTERNAL });

# FLIXO BUSINESS — finance and approval gates

Scope owner: agent `flixo-business-ai-B` (parallel development, review, testing, debugging, security, QA).

## Why this exists

`MINIJOY/brain.md` sets a hard rule:

> Never spend the owner's money, purchase credits, launch ads, subscribe to services, issue refunds, or change prices without explicit human approval.
> Never send external messages, publish content, or contact prospects autonomously; prepare drafts for human approval.

When this work started there was **no code anywhere in the repository that enforced that rule**. The rule lived only in prose. A prose rule cannot be tested, and nothing prevented a future feature from calling a payment or messaging API directly.

This directory adds the smallest enforcement core that can be tested, plus a suite that fails if the rule is ever bypassed.

## What the gate guarantees

`src/approval-gate.js` is the only place in this package where an effect can happen. Every action with an outside effect is declared in `src/action-kinds.js` as either:

- `money` — moves or commits funds, or changes what customers are charged;
- `external` — reaches a person or a public channel outside the system.

Both classes require a human approval before they run.

| Property | Mechanism | Test |
| --- | --- | --- |
| Deny by default | `execute()` requires a grant that exists in the gate | `execution without any approval grant is denied…` |
| Human only | approver must be registered with `kind: "human"` and role `owner`/`finance_lead` | `non-human approvers cannot be registered`, `roles without finance authority…` |
| No self-approval | requester id may not equal approver id | `a requester cannot approve their own request` |
| Single use | grant is marked consumed before the provider runs | `a grant cannot be replayed`, `concurrent execution…` |
| Exact binding | SHA-256 over kind + params + amount + currency | `tampered amount…`, `tampered parameters…`, `swapping the currency…` |
| Budget cap | cumulative authorised spend per currency | `the budget cap is enforced cumulatively…` |
| Revocable | `revoke()` kills an unused grant | `a revoked grant cannot be executed` |
| Expiry | request and grant TTLs | `an expired request…`, `an expired grant…` |
| No double spend on failure | grant consumed before the provider call | `a provider failure consumes the grant…` |
| Providers are unreachable | provider table lives in a `#private` field, never returned | `the gate exposes no way to reach the provider table` |

### Lifecycle

```js
const { gate } = createBusinessRuntime({
  transport: ({ provider, payload }) => realTransport(provider, payload),
  budgets: { USD: 5_000 },              // minor units
  approvers: [{ id: "owner-1", role: "owner" }],
});

const request = gate.requestApproval({
  kind: "payment.charge",
  params: { orderId: "o-1" },
  amountMinor: 2_500,
  currency: "USD",
  requestedBy: "agent-sales",
});

// Nothing has happened yet. A human must act.
const grant = gate.approve(request.requestId, { approverId: "owner-1" });

await gate.execute({
  requestId: request.requestId,
  grantId: grant.grantId,
  kind: "payment.charge",
  params: { orderId: "o-1" },
  amountMinor: 2_500,
  currency: "USD",
});
```

Any drift between the approved action and the executed action is rejected with `GateError` code `APPROVAL_MISMATCH`.

## Why the proof is not vacuous

Three layers, all in `test/`:

1. **`approval-gate.test.js`** — 30 targeted attacks: forged grant, replay, concurrent replay, self-approval, agent approver, role escalation, expiry, amount/param/currency/kind tampering, budget overrun, revocation, cross-request grant reuse, provider failure, mutation of caller-owned params after approval, frozen-view tampering.
2. **`approval-invariant.test.js`** — seeded pseudo-random operation streams (5 seeds × 220 steps) mixing valid requests, human approvals, forged grants and tampered executions. After **every** step it asserts: every provider call has a human-issued grant, every ledger entry names a human approver, ledger totals equal the gate's accounting, and authorised spend never exceeds budget. A companion test asserts the generator actually reaches the happy path and also produces denials, so the invariant is not trivially true.
3. **`no-bypass-audit.test.js`** — a structural scan of `src/`. It fails if any file gains `fetch(`, a raw network module, an HTTP client dependency, `child_process`, `fs`, `eval`/`new Function`, or reads `process.env`. It also pins the provider invocation to a single call site inside `execute()`, forbids returning the provider table, requires every provider to map to a gated action kind, and pins the package's public exports to a reviewed allowlist.

Mutation check: twelve deliberate regressions were introduced one at a time against a validated green baseline — removing the single-use guard, self-approval guard, fingerprint comparison, budget cap, human-only check, expiry check, revocation check, grant/request binding, approver-conflict check, kind check, request-status advance, and the provider-before-consumption ordering. Every one was caught by at least one test, and each failure named the specific guarantee it broke. Adding a `fetch()` to `src/` was also caught by the audit.

## Running the tests

From the repository root (this is what CI runs):

```bash
npm test
```

Only this package:

```bash
node --test "FLIXO-BUSINESS/test/*.test.js"
```

## Known limits (not yet proven)

The gate proves the *shape* of the rule. It cannot prove intent, identity, or the correctness of the provider behind `transport`. Residual risks that need work before this touches real money:

1. **Approver identity is asserted, not authenticated.** `registerApprover` trusts whatever id the composition root supplies. A real deployment must bind approver ids to an authenticated human session (SSO, MFA) before `approve()` is exposed anywhere.
2. **No approval UI or audit export.** `gate.ledger()` is in-memory. Production needs append-only persistence and a human-readable approval inbox.
3. **Provider semantics are out of scope.** The gate guarantees one authorised call per grant; it does not guarantee the payment provider is idempotent. `transport` should send the `grantId` as an idempotency key.
4. **Nothing is wired to a live endpoint.** `transport` is injected and, in tests, simulated. No payment, messaging, or publishing provider has been contacted, and no deployment exists.
5. **Cross-project gap (reported, not edited).** `worker.js`, `FLIXO100/command-center/worker.js` and the FLIXO100 agent routers can reach external providers today with no approval step. They are outside this scope; they should be migrated to route effects through this gate or an equivalent.

## Status

Gate implemented and tested in isolation. **Not** wired to any live provider, **not** deployed, **no** real money or external message has been sent.

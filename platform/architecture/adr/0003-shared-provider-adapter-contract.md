# ADR-0003 — Shared provider-adapter contract

- **Status:** Accepted
- **Date:** 2026-12-01
- **Owner:** AI Architect (FLIXO GROUP)
- **Related:** ADR-0001 (module boundaries), ADR-0002 (CORE → Command Center)

## Context

Two external AI providers are already integrated, each with its own conventions:

| Integration | File | Provider | Style | Config | Failure shape |
|---|---|---|---|---|---|
| Video generation | `worker.js` | fal.ai queue (PixVerse V6) | async submit → poll → fetch | `FAL_API_KEY`, `MINIJOY_API_SECRET` | raw provider JSON + HTTP status |
| Text reasoning | `FLIXO100/brain.js` | OpenAI Responses API | sync | `FLIXO_AI_API_URL`, `FLIXO_AI_API_KEY`, `FLIXO_AI_MODEL` | `{ok:false, status:"provider_error", httpStatus, detail}` |

Both were written independently, so callers cannot treat them uniformly. Future
projects (FLIXO MASTER AI, MINIJOY Agent Team) will add more providers. Without a
contract, each new integration invents a new error shape and a new place to leak
a key.

## Decision

Define **Provider Adapter Contract v1**. It is a *specification plus an
executable checker* (`contracts/provider-adapter.contract.js`), not a shared
package: adapters stay inside their own project (ADR-0001) and are validated
against the contract by the architecture test suite.

### 1. Adapter surface

An adapter is a plain object:

| Field / method | Required | Contract |
|---|---|---|
| `id` | yes | stable kebab-case string, e.g. `fal-pixverse-v6` |
| `kind` | yes | `"text"` or `"video_queue"` |
| `requiredConfig` | yes | array of env variable **names** the adapter needs |
| `describe()` | yes | `{id, kind, capabilities: string[]}`; no secrets |
| `health({env})` | yes | `{configured: boolean, missing: string[]}`; never reveals values |
| `generate({task, language, params, env, signal})` | `kind: "text"` | returns a result envelope |
| `submit({input, env, signal})` | `kind: "video_queue"` | returns `{ok, status, jobId, providerJobId, pollAfterMs}` |
| `poll({jobId, env, signal})` | `kind: "video_queue"` | `status` ∈ `queued` \| `running` \| `completed` \| `failed` |
| `fetchResult({jobId, env, signal})` | `kind: "video_queue"` | `{ok, status, assets: [{type:"video", url}]}` |

### 2. Result envelope

Every call returns the same envelope. Fields:

| Field | Type | Rule |
|---|---|---|
| `ok` | boolean | required |
| `status` | string | required; canonical value when `ok === false` |
| `error` | string | required when `ok === false`; ≤ 1000 chars; redacted |
| `httpStatus` | number | optional, upstream HTTP status |
| `missing` | string[] | required and non-empty when `status === "provider_not_configured"` |
| `externalActionTaken` | `false` | required, literal `false` |
| `output` / `assets` | object / array | optional, normalized provider payload |
| `meta` | object | optional (`provider`, `model`, `durationMs`); never secrets |

Canonical failure statuses:
`provider_not_configured`, `provider_error`, `rate_limited`, `timeout`,
`invalid_provider_response`, `empty_response`, `invalid_input`.

### 3. Invariants

- **I1 — No throw on provider failure.** Transport errors, non-2xx responses and
  unparseable bodies return `ok:false`. Exceptions are reserved for caller
  input errors (`TypeError`, `RangeError`) raised *before* any network call.
- **I2 — Validate before send.** Inputs are bounded before the request: 8 000
  chars for the planning brain, 6 000 for director/specialist briefs, 2 048 UTF-8
  bytes for video prompts.
- **I3 — Env-only configuration.** Keys are read from the runtime environment,
  never from a request body, query string, or client file. Error text is
  truncated (1 000 chars) so a provider echo cannot leak request data.
- **I4 — `externalActionTaken === false` always.** Adapters call exactly one
  provider and perform no other side effect (no database write, no message, no
  publish, no payment).
- **I5 — No raw provider payload at the top level.** Normalized output only; the
  provider body is either mapped into `output`/`assets` or discarded.
- **I6 — No secrets in results, logs, or error strings.** A key matching
  `/api[-_]?key|token|secret|authorization|password/i` in the envelope is a
  contract violation.

### 4. Conformance status (honest, as of 2026-12-01)

| Adapter | Level | Verdict | Gaps |
|---|---|---|---|
| `FLIXO100/brain.js` | 1 (text) | **Partial** | failure branches omit `externalActionTaken`; legacy status names (`brain_not_configured`, `empty_model_response`); `detail` used instead of `error`; no `describe()`/`health()`; no timeout or `AbortSignal` |
| `worker.js` (fal.ai) | 2 (video queue) | **Partial** | returns provider JSON and HTTP codes directly instead of an envelope; `describe()`/`health()` absent (health is a route, not an adapter call); no timeout; `externalActionTaken` not expressed |

Both adapters keep their **current** behaviour — this ADR does not change
production code. Migration is requested in
`requests/ARCH-REQ-001-provider-adapter-conformance.md`. Until migration,
`normalizeProviderResult()` in the contract module maps legacy shapes so callers
and tests can reason about them, and reports the fields that are genuinely
missing instead of inventing them.

## Consequences

**Positive**

- One error vocabulary across text and video providers; a caller can branch on
  `status` without provider-specific knowledge.
- Secret leakage becomes a testable violation rather than a review habit.
- New integrations get a checklist instead of a precedent to copy.

**Negative / accepted trade-offs**

- The envelope is a superset of what `worker.js` returns today, so the video
  adapter needs a translation layer at the HTTP edge.
- `normalizeProviderResult()` is a compatibility shim with an expiry: it should
  be deleted once ARCH-REQ-001 lands.
- The checker validates shape, not behaviour (it cannot prove a timeout exists).

## Compliance check

```bash
npm test
```

`platform/architecture/test/provider-adapter-contract.test.js` runs the **real**
`FLIXO100/brain.js` `think()` against an injected mock `fetch` (no credentials,
no network) and asserts the envelope invariants, including the documented gaps.

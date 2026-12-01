# ARCH-REQ-001 — Provider-adapter conformance and test coverage

- **Filed by:** AI Architect (FLIXO GROUP)
- **Date:** 2026-12-01
- **Authority:** ADR-0003 (shared provider-adapter contract), ADR-0001, ADR-0002
- **Status:** Open — no project source changed by the architecture specialist
- **Blocking?** No. Current behaviour is preserved; these are hardening items.

Because this specialist may not edit project directories, the changes below are
requested from the owning projects.

## R1 — FLIXO 1000 AI CORE: `FLIXO100/brain.js` (owner: FLIXO CORE)

1. Add `externalActionTaken: false` to the four early-return branches
   (`brain_not_configured`, `provider_error`, `empty_model_response`, and the
   parse-failure branch). Today only the success paths carry it, so a caller
   cannot assert the invariant uniformly.
2. Rename legacy statuses: `brain_not_configured` → `provider_not_configured`,
   `empty_model_response` → `empty_response`. Keep a deprecation window if any
   client already branches on the old names.
3. Return `error` instead of `detail` for provider failures (contract field
   name), keeping the 1 000-character truncation.
4. Add `health({env})` → `{configured, missing}` and `describe()` so the module
   satisfies the adapter surface rather than only the envelope.
5. Add an `AbortSignal` timeout to the `fetch` call (no timeout exists today; a
   hung provider hangs the Worker request).

Until R1 lands, `normalizeProviderResult()` in
`platform/architecture/contracts/provider-adapter.contract.js` maps the legacy
shape and the test suite reports the missing fields.

## R2 — MINIJOY API: `worker.js` (owner: MINIJOY API)

1. Wrap the fal.ai queue interaction in the ADR-0003 envelope
   (`ok`, `status`, `error`, `httpStatus`, `externalActionTaken: false`) at the
   adapter boundary. The public HTTP routes may keep their current JSON, but the
   provider call itself should produce an envelope so the video and text
   providers fail identically.
2. Add `describe()` / `health()` for the fal adapter (`FAL_API_KEY` presence
   only — never the value).
3. Add a request timeout for submit, status, and result calls.
4. Add tests for timeout, provider 5xx, and malformed provider JSON. The current
   7 tests cover success, 401, empty prompt, untrusted queue URL, status and
   result — but not provider failure paths.

## R3 — FLIXO CORE: test suite (owner: FLIXO CORE)

`FLIXO100/*.js` has no tests. The safety-critical behaviour lives there:

- `runApprovedAssignment({ approval: false, ... })` must return
  `approval_required` and never call the provider.
- `planOwnerCommand()` must force `ownerApprovalRequired: true` even when the
  model returns `false`.
- A specialist id outside `pilot-002`/`pilot-004` must be rejected.

ADR-0002 makes these the boundary between CORE and Command Center, so they
should be covered before Command Center is exposed to more users.

## R4 — FLIXO AI: mount point (owner: FLIXO AI)

`FLIXO/api.js` exports `handleFlixoRequest()` but nothing imports or mounts it,
so the `/api/films/plan` route is unreachable in the deployed tree. Decide the
host (extend `server.js`, a separate Worker, or remove the file) and record it.

## R5 — FLIXO 1000 AI: router duplication (owner: FLIXO CORE)

`FLIXO100/index.html` inlines its own keyword table instead of importing
`router.js`. The two lists already differ (the page has 10 teams; `router.js`
has 5). Either import the module or label the page table as a separate artefact
so the divergence is intentional.

## R6 — MINIJOY Agent Team: registry reconciliation (owner: MINIJOY Agent Team)

`agents/manifest.json` defines `developer`, `director`, `sales`, `operator`;
`agents/agent-config.json` defines `tech`, `sales`, `orders`, `manager`. Two
registries, two vocabularies, no mapping. Pick one canonical list (or add an
explicit mapping table) before any runtime is built.

## R7 — MINIJOY API: public-client authentication (owner: MINIJOY API)

`worker.js` uses a shared `x-minijoy-secret` and wildcard CORS. That is
acceptable only for trusted server-to-server callers (already recorded in
`AUDIT.md`). Before a public browser or mobile client calls generation, replace
it with short-lived user tokens, exact-origin CORS, rate limits, and quotas.

## Response protocol

The owning project should reply by opening its own pull request that references
this request ID and ADR-0003. This specialist will then re-run
`platform/architecture/test/` against the updated code.

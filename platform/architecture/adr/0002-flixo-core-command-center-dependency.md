# ADR-0002 — FLIXO CORE ↔ COMMAND CENTER dependency

- **Status:** Accepted
- **Date:** 2026-12-01
- **Owner:** AI Architect (FLIXO GROUP)
- **Supersedes:** nothing
- **Related:** ADR-0001 (module boundaries), ADR-0003 (provider adapter)

## Context

FLIXO 1000 AI is split over two directories:

- **CORE** — `FLIXO100/brain.js`, `director.js`, `specialists.js`, `router.js`
  plus registry data and a static page.
- **COMMAND CENTER** — `FLIXO100/command-center/worker.js`, `index.html`,
  `wrangler.toml`.

The name of this ADR is intentionally read in both directions, so the actual
import direction is stated explicitly below. It is **Command Center → CORE**:

```
FLIXO100/command-center/worker.js
        └── ../director.js
                ├── ./brain.js          (provider adapter)
                └── ./specialists.js
                        └── ./brain.js
```

There is no reverse edge today, and none is allowed.

CORE is where the safety behaviour lives: `director.js` sets
`ownerApprovalRequired: true` on every proposal, `runApprovedAssignment()`
refuses to run unless `approval === true`, and `brain.js` returns
`externalActionTaken: false`. Command Center is where the owner token, CORS
allowlist and HTTP status codes live.

## Decision

1. **CORE is a headless library.** It must contain no HTTP handler, no CORS
   logic, no authentication, no deployment configuration, and no Node built-ins.
   It must remain bundleable by `wrangler`/esbuild as plain ESM.
2. **Command Center is the only edge consumer.** It owns `FLIXO_OWNER_TOKEN`
   verification, the CORS allowlist (`FLIXO_ALLOWED_ORIGINS`, same-origin
   always allowed), the 12 000-byte body limit, and the HTTP mapping
   (`200` proposal, `400` request error, `401` unauthorized, `502` provider
   error, `503` provider not configured).
3. **CORE never imports Command Center.** Enforced by
   `platform/architecture/test/module-boundaries.test.js`.
4. **Approval is never inferred from model output.** CORE marks every plan with
   `requiresHumanApproval: true`; Command Center may only execute when the
   client sends `approval === true` *and* presents the owner bearer token. A
   model that returns `ownerApprovalRequired: false` must not unlock execution.
5. **CORE stays dependency-free.** Adding an npm dependency to `FLIXO100/*.js`
   requires an ADR update, because the Command Center Worker bundles those files
   directly.

## Current contract between the two

| Direction | Payload | Notes |
|---|---|---|
| CC → CORE | `planOwnerCommand({ command, language, env })` | max 6 000 chars; returns `{ok, status, plan, externalActionTaken:false, requiresHumanApproval:true}` |
| CC → CORE | `runApprovedAssignment({ approval, specialistId, brief, language, env })` | requires `approval === true`; only `pilot-002`, `pilot-004` |
| CORE → CC | result envelope | must never contain provider keys, only `{ok, status, error?, httpStatus?, missing?}` |

## Consequences

**Positive**

- Safety invariants (approval gate, no external actions, no secrets) have one
  home and one test target.
- Command Center stays thin: it can be re-deployed or replaced without touching
  business logic.

**Negative / accepted trade-offs**

- **The deploy unit is not self-contained.** `wrangler deploy` in
  `FLIXO100/command-center/` bundles `../director.js`, `../brain.js` and
  `../specialists.js`, which live outside that directory. This works with
  esbuild today, but moving or renaming CORE files breaks the Worker build with
  no test to catch it (CORE has no test suite).
- **No version pin.** Command Center always consumes CORE at `HEAD`; a CORE
  change ships to the edge on the next deploy.
- CORE cannot be published as a package without a separate decision (deferred;
  see `requests/ARCH-REQ-001`).

## Mitigations in force

- `platform/architecture/test/module-boundaries.test.js` asserts the import edge
  exists, that it points in the allowed direction, and that CORE contains no
  Node built-ins.
- `platform/architecture/contracts/provider-adapter.contract.js` validates the
  result envelope CORE returns to Command Center.
- Any change to the CORE export list (`planOwnerCommand`,
  `runApprovedAssignment`, `think`, specialist runners) requires updating this
  ADR and the Command Center route handlers in the same pull request.

## Revisit trigger

Revisit if any of the following happens: a second project imports CORE, CORE
gains a dependency, or CORE must be deployed independently of Command Center.

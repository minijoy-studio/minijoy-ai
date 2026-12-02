# FLIXO GROUP — Architecture

Architecture authority for the `minijoy-studio/minijoy-ai` monorepo and its
eight projects. This directory contains **decisions and checks only**; it never
contains project source and is never imported by a project.

Maintained by: AI Architect (FLIXO GROUP) · Branch: `agent/specialist-architect`

## Decisions

| ADR | Title | Status |
|---|---|---|
| [0001](adr/0001-module-boundaries-per-project.md) | Module boundaries per project | Accepted |
| [0002](adr/0002-flixo-core-command-center-dependency.md) | FLIXO CORE ↔ COMMAND CENTER dependency | Accepted |
| [0003](adr/0003-shared-provider-adapter-contract.md) | Shared provider-adapter contract | Accepted |
| [0004](adr/0004-register-flixo-scaffolding-directories.md) | Register the FLIXO scaffolding directories | Accepted |

## The projects

| # | Project | Path | Layer | Runs today |
|---|---|---|---|---|
| 1 | MINIJOY API | `/worker.js`, `/server.js`, `/index.html` | L2 + L3 | yes (Cloudflare Worker / Node) |
| 2 | MINIJOY Agent Team | `/agents/` | L0 | no — specification |
| 3 | MINIJOY Business Brain | `/MINIJOY/brain.md` | L0 | no — policy |
| 4 | FLIXO AI | `/FLIXO/` | L1 + L2 + L3 | partly (planning only, no renderer) |
| 5 | FLIXO MASTER AI | `/FLIXO-MASTER/` | L0 | no — specification |
| 6 | FLIXO 1000 AI CORE | `/FLIXO100/*.js`, `/FLIXO100/*.json` | L1 | yes, as a library |
| 7 | FLIXO Command Center | `/FLIXO100/command-center/` | L2 + L3 | yes (Cloudflare Worker + dashboard) |
| 8 | MINIJOY PHONE AI | `/PHONE-AI/` | L3 | PWA yes, Android prototype yes |
| 9 | FLIXO AI STUDIO | `/FLIXO-STUDIO/` | L0 | no — scaffold (ADR-0004) |
| 10 | FLIXO BUSINESS AI | `/FLIXO-BUSINESS/` | L0 | no — scaffold (ADR-0004) |
| 11 | FLIXO AI LOCALIZE | `/FLIXO-LOCALIZE/` | L0 | no — scaffold (ADR-0004) |
| 12 | FLIXO GROUP Management | `/flixo-group/` | L0 | tooling only (`manage.py`, JSON tracker) |

Layers: **L0** specs/policies · **L1** pure domain libraries · **L2** adapters
(HTTP, auth, provider calls — the only layer allowed to read secrets) ·
**L3** clients (no secrets, talk to L2 routes only). Arrows point downward only.

## Contracts and checks

- [`contracts/provider-adapter.contract.js`](contracts/provider-adapter.contract.js)
  — executable checker for ADR-0003: result envelope, canonical statuses,
  `externalActionTaken === false`, no credential-like keys, adapter surface.
- [`test/`](test/) — architecture test suite, discovered by the root
  `npm test` (`node --test`):
  - `adr.test.js` — every ADR has Status/Context/Decision/Consequences and is
    indexed above.
  - `module-boundaries.test.js` — every registered project path exists, every
    non-hidden top-level directory has a registry entry (ADR-0004), no
    forbidden import edges, FLIXO CORE stays Node-free.
  - `provider-adapter-contract.test.js` — runs the **real**
    `FLIXO100/brain.js` against a mock `fetch` (no credentials, no network) and
    checks the envelope, including known gaps.
  - `director-approval.test.js` — runs the **real** `FLIXO100/director.js` and
    proves `runApprovedAssignment()` needs a literal `approval: true`, bounds
    briefs before any provider call, and never reports an external action.

Run from the repository root:

```bash
npm test
```

## Cross-project requests

Open items that require a change **inside a project directory** are filed here
instead of being edited by this specialist:

- [ARCH-REQ-001](requests/ARCH-REQ-001-provider-adapter-conformance.md) —
  provider-adapter conformance and test coverage.

## Known limits of these decisions

- The ADRs describe the repository as it is on 2026-12-01. Nothing here deploys,
  activates a model, or verifies a live provider call.
- The architecture suite proves shape and import direction, not runtime
  behaviour such as timeouts or retries.
- `platform/architecture/` is documentation: it cannot enforce boundaries at
  build time, only in CI through `npm test`.

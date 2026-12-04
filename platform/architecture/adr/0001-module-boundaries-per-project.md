# ADR-0001 — Module boundaries per project

- **Status:** Accepted
- **Date:** 2026-12-01
- **Owner:** AI Architect (FLIXO GROUP)
- **Scope:** `platform/architecture/` only. No project source is changed by this decision.

## Context

`minijoy-studio/minijoy-ai` is one repository containing eight products at very
different maturity levels:

- two runnable code prototypes (MINIJOY API, FLIXO AI),
- one runnable library + edge deployment (FLIXO 1000 AI CORE + Command Center),
- two written specifications with no code (FLIXO MASTER AI, MINIJOY Agent Team),
- one policy document (MINIJOY Business Brain),
- one client-only product (MINIJOY PHONE AI).

Deployment targets differ (Cloudflare Worker, Railway/Node, static hosting,
Android APK). There is no workspace tooling: the only `package.json` is at the
repository root and only covers the MINIJOY API. The only automated tests are
`test/worker.test.js` (7 tests).

Without written boundaries, shared helpers drift into copies, secrets leak into
client code, and a change to one product can silently break another.

## Decision

Each project is a **self-contained deployable unit** that owns its entry point,
its configuration names, and its tests. Cross-project code sharing happens
through **contracts and specs**, not through imports, until a third consumer
justifies a package (see ADR-0003).

Four layers, with arrows allowed only downward:

| Layer | Kind | May read secrets | May do I/O |
|---|---|---|---|
| L0 | Specs, policies, registries | no | no |
| L1 | Pure domain libraries (ESM, no HTTP) | no | no |
| L2 | Adapters: HTTP surface, auth, provider calls | yes (env only) | yes |
| L3 | Clients: browser pages, PWA, Android | **no** | via L2 routes only |

### Project registry and module boundaries

| # | Project | Path | Layer | Modules it owns | Public surface |
|---|---|---|---|---|---|
| 1 | MINIJOY API | `/worker.js`, `/server.js`, `/index.html`, `/test/` | L2 + L3 | `worker.js` edge handler (fal.ai queue, `x-minijoy-secret` auth, CORS), `server.js` Node/Railway host (`/`, `/videos/*`, injects the API secret for `/api/*`), `index.html` web client | `GET /health`, `POST /api/generate`, `GET /api/status/:id`, `GET /api/result/:id` |
| 2 | MINIJOY Agent Team | `/agents/` | L0 | `manifest.json` (developer/director/sales/operator), `agent-config.json` (tech/sales/orders/manager + approval gates), `README.md` (shared agent contract, order state machine) | none (specification) |
| 3 | MINIJOY Business Brain | `/MINIJOY/brain.md` | L0 | Operating loop, pricing and safety rules, reporting format | none (policy) |
| 4 | FLIXO AI | `/FLIXO/` | L1 + L2 + L3 | `film-pipeline.js` pure planning domain (`createFilmPlan`, `buildScenePrompt`), `api.js` Node HTTP adapter, `index.html` landing/studio | `GET /api/health`, `POST /api/films/plan`, `POST /api/films/:id/scenes/:n/prompt` (501) |
| 5 | FLIXO MASTER AI | `/FLIXO-MASTER/` | L0 | Repair-marketplace scope, roles, rollout phases | none (specification) |
| 6 | FLIXO 1000 AI CORE | `/FLIXO100/*.js`, `/FLIXO100/*.json`, `/FLIXO100/index.html` | L1 | `brain.js` provider adapter, `director.js` proposal/approval orchestration, `specialists.js` pilot workflows, `router.js` keyword routing, registry data (`agents.json`, `directions-100.json`, `pilot-10-agents.json`), static registry page | ESM exports only; **no HTTP surface** |
| 7 | FLIXO Command Center | `/FLIXO100/command-center/` | L2 + L3 | `worker.js` owner-authenticated edge API, `index.html` owner dashboard, `wrangler.toml` (`flixo-command-center-api`) | `GET /api/health`, `POST /api/command`, `POST /api/execute` |
| 8 | MINIJOY PHONE AI | `/PHONE-AI/` | L3 | PWA shell (`index.html`, `sw.js`, `manifest.webmanifest`, `icon.svg`), Android prototype (`android/`, accessibility service) | none (client only) |
| 9 | FLIXO GROUP | `/flixo-group/` | L0 | Monorepo status, project/agent/deployment registries, blocker log, `manage.py` operator script | none (management data) |
| 10 | FLIXO Business | `/FLIXO-BUSINESS/` | L0 | Placeholder scope README; no code or runtime surface | none (specification) |
| 11 | FLIXO Localize | `/FLIXO-LOCALIZE/` | L0 | Placeholder scope README; no code or runtime surface | none (specification) |
| 12 | FLIXO Studio | `/FLIXO-STUDIO/` | L0 | Placeholder scope README; no code or runtime surface | none (specification) |

Rows 9-12 register group tooling and the placeholder project directories added
with the FLIXO GROUP monorepo map. They own no HTTP surface and import no
project code.

### Import rules

Allowed:

- `FLIXO100/command-center/worker.js` → `FLIXO100/director.js` (the single
  documented cross-project edge; see ADR-0002).
- `FLIXO/api.js` → `FLIXO/film-pipeline.js` (same project).
- `server.js` → `worker.js` (same project).

Forbidden:

- Any L1 module importing an L2 module (e.g. `FLIXO100/brain.js` importing
  `command-center/worker.js`).
- Any MINIJOY module importing a FLIXO module, or the reverse.
- Any project importing `platform/architecture/` (it is documentation and
  contract checks only).
- Any L3 client importing a project's L1 library or holding a provider secret.

These rules are enforced by
`platform/architecture/test/module-boundaries.test.js`, which reads the real
source tree.

## Consequences

**Positive**

- Every product stays independently deployable and testable; no new build tool
  is required for the monorepo to work.
- Secret handling is concentrated in L2, which is small and reviewable.
- Boundaries are executable: a violating import fails `npm test`.

**Negative / accepted trade-offs**

- Duplication is accepted: MINIJOY API and FLIXO CORE each own a provider
  adapter with a different error shape. ADR-0003 defines the shared contract
  they must converge on.
- L0 specs can drift from code (for example `agents/manifest.json` names
  `developer`/`director` while `agents/agent-config.json` names `tech`/`orders`).
  Reconciliation is tracked in `requests/ARCH-REQ-001`.
- No package boundary means nothing stops a developer from adding a forbidden
  import — only the test does.

## Compliance check

Run from the repository root:

```bash
npm test
```

The architecture suite fails if a project path in the registry disappears, if a
forbidden import appears, or if a new project directory is added without a
registry entry.

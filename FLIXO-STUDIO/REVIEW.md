# FLIXO AI STUDIO — Review of A's scaffold (structure & security)

Reviewer: agent B (parallel development, review, testing, security, QA)
Date: 2026-12-01
Base commit reviewed: `main` @ `33bf512`

## 1. What was actually reviewed

The task asked for a review of A's scaffold in `FLIXO-STUDIO/`. **That directory
does not exist on any branch or PR** (checked `main`, `agent/minijoy-ai-a`,
`agent/minijoy-ai-b`, `agent/flixo-ai-b`, `agent/flixo-command-center-a`,
`feat/flixo-command-center-mvp-backend`, `feat/flixo-crm-revenue-payments`,
`fix/flixo-command-center-preview-staging`, `flixo/30min-film-pipeline`,
`feature/add-devops-ai-agent`, `production`, `railway-migration`).

A's FLIXO work currently lives at:

| Path | Role | Branch that owns it |
| --- | --- | --- |
| `FLIXO100/command-center/worker.js` | Cloudflare Worker API (health, command, execute) | `main`, tests on `agent/flixo-command-center-a` |
| `FLIXO100/director.js` | AI Director: plans, approval gate | `main` |
| `FLIXO100/brain.js` | OpenAI Responses adapter | `main` |
| `FLIXO100/specialists.js` | Two pilot specialist workflows | `main` |
| `FLIXO/` (`api.js`, `film-pipeline.js`, `index.html`) | Film-planning API + frontend prototype | `main` |
| `FLIXO100/command-center/{wrangler*.toml, migrations/, index.html}` | Deploy config + D1 schema | `feat/flixo-command-center-mvp-backend` |

This review therefore covers those modules. It is a genuine code review, not a
review of a `FLIXO-STUDIO/` tree that does not exist yet.

## 2. Structure

**Good.**
- Clean layering: `worker.js` (HTTP / CORS / auth) → `director.js` (planning +
  approval) → `brain.js` (provider adapter) → `specialists.js` (workflows). Each
  module has one job.
- The Director never executes external actions. `/api/execute` requires an
  explicit `approval === true`, and results carry `externalActionTaken: false`
  and `requiresHumanApproval: true`. This matches the "human-in-the-loop" claim
  in the docs.
- Honest status reporting: `/api/health` exposes `aiConfigured` /
  `ownerAuthConfigured`; docs state plainly that no durable queue, billing,
  customer accounts, or revenue exist yet.
- Configuration is via Worker secrets/vars, never hard-coded keys.

**Risks.**
- Four separate HTTP surfaces now exist in the monorepo: root `worker.js`
  (MINIJOY/PixVerse), root `server.js` (Node), `FLIXO/api.js` (Node film
  planning), and `FLIXO100/command-center/worker.js` (FLIXO Command Center).
  This is expected during parallel work but needs a single documented owner per
  surface before launch.
- `feat/flixo-command-center-mvp-backend` introduces D1 persistence and rewrites
  `worker.js`. That is a large behavioural change landing alongside A's test
  branch; the two need to be reconciled before merge (see §5).

## 3. Security findings

Severity is relative to an owner-only, pre-launch backend.

| # | Severity | Finding | Evidence |
| --- | --- | --- | --- |
| 1 | Medium | Bearer token compared with `===` (not constant-time) | `worker.js` `authorized()`: `supplied.slice(7) === expected` |
| 2 | Medium | No rate limiting or spend cap on `/api/command` and `/api/execute` | no `rate limit`/`throttle` code anywhere in `FLIXO/`, `FLIXO100/` |
| 3 | Low | Provider error detail echoed to the client | `brain.js` returns `detail` (≤1000 chars); `worker.js` returns it on 502 |
| 4 | Low | Request body buffered fully before the size check | `worker.js` `readBody()`: `await request.text()` then `raw.length > MAX_BODY` |
| 5 | Low | Provider URL not validated (scheme/host) before `fetch` | `brain.js` `fetch(env.FLIXO_AI_API_URL, …)` |
| 6 | Low | `JSON.parse` error text surfaced verbatim in 400 | `worker.js` catch → `String(error.message)` |
| 7 | Info | `/api/health` reveals config booleans | intentional, low value to an attacker |
| 8 | Info | D1 `database_id` committed in `wrangler.preview.toml` | resource identifier, not a credential — acceptable |
| — | Good | No committed secrets | grep for keys/tokens/passwords across `FLIXO/`, `FLIXO100/` → none |
| — | Good | Exact-origin CORS allow-list; `*` not honoured as allow-all | `worker.js` `corsHeaders()` |
| — | Good | Body size cap (12000) and typed input validation | `worker.js`, `film-pipeline.js`, `specialists.js` |
| — | Good | Secrets supplied only via Worker secrets/vars | `API-SETUP.md` |

### Recommended fixes (priority order)

1. **Constant-time token compare.** Hash both sides (e.g. `crypto.subtle.digest`
   SHA-256) and compare the digests, or use a constant-time routine. Removes the
   timing side channel on the owner token.
2. **Rate limit + budget guard.** Add per-token request limits and a provider
   spend ceiling so a leaked owner token cannot cause unbounded cost.
3. **Strip provider detail from responses.** Return a generic
   `provider_error` to the client; log the provider detail server-side only.
4. **Cap the body before buffering.** Check `Content-Length` and stream with an
   early abort, instead of reading the whole body first.
5. **Validate `FLIXO_AI_API_URL`** (https + allow-listed host) to close an SSRF
   foot-gun if the env var is ever misconfigured.
6. `FLIXO/api.js`: no auth on `POST /api/films/plan`. Acceptable today because it
   only builds a plan and calls no provider, but it must gain auth before it can
   trigger paid generation, and it currently sets no CORS headers.

## 4. Test coverage that exists today

| Scope | Command | Result |
| --- | --- | --- |
| root MINIJOY worker | `npm test` (main) | 7 pass |
| A command-center worker (`agent/flixo-command-center-a`) | `node --test FLIXO100/command-center/worker.test.js` | 34 pass |
| FLIXO film/API (`agent/flixo-ai-b`) | `node --test FLIXO/test/*.test.js` | 29 pass |
| FLIXO-STUDIO baseline (this branch) | `cd FLIXO-STUDIO && npm test` | 9 pass |

`FLIXO100/command-center/worker.test.js` is strong (auth, CORS, approval, size
limits) but **is not on `main`** — on `main` the command-center worker has no
tests. The FLIXO-STUDIO baseline closes part of that gap on `main`.

## 5. CI baseline risk (important)

`feat/flixo-command-center-mvp-backend` (PR #5) **deletes**
`.github/workflows/test.yml`, deletes `test/worker.test.js`, and removes the
`test` script from `package.json`. If merged as-is, the repository loses its
only Node CI job and its root test suite. Any FLIXO test baseline must be in
place **before** that branch merges. See `FLIXO-STUDIO/ci/flixo-studio-ci.yml`.

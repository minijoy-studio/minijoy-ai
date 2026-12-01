# FLIXO GROUP — Blockers

Blockers are ordered by what must be resolved first. Nothing below is a
prediction; each item is a concrete dependency verified during inspection on
2026-12-01.

## B1 — Seven of eight projects have no repository (blocks 14/16 agents)

Only `minijoy-studio/minijoy-ai` exists. `FLIXO AI`, `FLIXO AI REPAIR`,
`FLIXO CORE AI`, `FLIXO COMMAND CENTER`, `FLIXO AI STUDIO`, `FLIXO BUSINESS AI`
and `FLIXO AI LOCALIZE` exist nowhere on the account or in the workspace.
Only partial specifications live in sub-folders of `minijoy-ai`.

| Project | Closest existing artifact | What is missing |
|---|---|---|
| FLIXO AI | `FLIXO/` landing prototype | backend, auth, payments, repo |
| FLIXO AI REPAIR | `FLIXO-MASTER/` spec | all implementation, repo |
| FLIXO CORE AI | `FLIXO100/` role registry | model integration, repo |
| FLIXO COMMAND CENTER | `FLIXO100/command-center/` | deployment, tests, repo |
| FLIXO AI STUDIO | none | everything, repo |
| FLIXO BUSINESS AI | `MINIJOY/brain.md` spec | all implementation, repo |
| FLIXO AI LOCALIZE | `FLIXO100/` role blueprints | localization engine, repo |

Resolution: create the repositories (or point the tracker at existing private
repos), then re-run `manage.py check`.

## B2 — MINIJOY backend is not deployed

`worker.js` is real and its 7 tests pass, but there are no
`CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` credentials in this
environment. `deploy.yml` has never run against real secrets, and no fal.ai
generation has ever been observed.

Resolution: provide Cloudflare credentials and `FAL_API_KEY`, deploy, then run
one real (low-cost) generation and verify a returned `video.url`.

## B3 — No end-user authentication

`server.js` injects `MINIJOY_API_SECRET` for *any* caller that reaches `/api/*`.
That protects the fal.ai key from browsers, but it does **not** authenticate
users — anyone who can reach the deployed server can spend provider credits.
Observed: an unauthenticated `POST /api/generate` was accepted by the local
server and only failed later for lack of a fal key (HTTP 500).

Resolution: add user sessions/tokens, server-side authorization, quotas and
rate limits before exposing generation publicly.

## B4 — Wildcard CORS

`worker.js` returns `access-control-allow-origin: *`. It must be the exact
production origin(s) before public launch.

## B5 — No payments, database, or production frontend

None of these exist in verified form. They are required by the mission's
"payments and other required integrations working" criterion.

## B6 — Independent-agent concurrency

OpenHands Cloud guidance is to keep <=5 conversations running at once.
Deploying 16 agents simultaneously is not advisable and would exceed safe
concurrency. `manage.py deploy` enforces a cap and deploys in batches.

## B7 — Deadline reality check

A verified "full production launch" of 8 products in 10 calendar days is not
achievable from the current starting point (1 of 8 repos, 0 of 8 deployed,
no auth/payments/db). The plan below is ordered by verified value, not by
optimistic promises.

None of the above prevents useful work from starting on MINIJOY AI today.

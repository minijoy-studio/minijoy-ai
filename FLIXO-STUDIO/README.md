# FLIXO AI STUDIO — test & CI baseline

This directory is the QA / test-and-CI baseline for the FLIXO AI STUDIO project.
It was created by agent B because **no `FLIXO-STUDIO/` directory existed** in the
repository at the start of the task (see `REVIEW.md` §1). A's current FLIXO
scaffold lives at `FLIXO100/command-center/` and `FLIXO/`.

## Run the tests

```bash
cd FLIXO-STUDIO
npm test        # node --test, zero dependencies, Node >= 20
```

## What the baseline covers

- Harness wiring (test script + CI template present).
- Security contract of A's command-center worker (imported read-only):
  no secret leakage from `/api/health`, owner-token auth on `/api/command`,
  exact-origin CORS with `*` rejected, approval gate on `/api/execute`,
  oversized-body rejection.
- Film-planner input validation and exact-duration scene scheduling.

The cross-directory imports are existence-guarded, so when the canonical
`FLIXO-STUDIO/` application code lands these groups skip instead of failing.

## CI

`ci/flixo-studio-ci.yml` is a ready workflow. GitHub only runs workflows from
`.github/workflows/` at the repo root, which is outside this agent's scope, so
the repository owner must install it:

```bash
cp FLIXO-STUDIO/ci/flixo-studio-ci.yml .github/workflows/flixo-studio-ci.yml
```

## Status / limitations

- This is a baseline, not the FLIXO-STUDIO application. It does not add product
  features.
- The provider-backed paths are not exercised here (no credentials, by design).
  Full behavioural coverage of A's worker exists on `agent/flixo-command-center-a`
  (`FLIXO100/command-center/worker.test.js`, 34 tests).
- See `REVIEW.md` for the structure/security review and prioritized fixes.

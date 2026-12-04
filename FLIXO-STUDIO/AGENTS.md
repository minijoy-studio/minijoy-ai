# FLIXO-STUDIO — agent memory

Scope: the `FLIXO-STUDIO/` directory of the `minijoy-studio/minijoy-ai` monorepo.
Role A owns architecture, coding, features, APIs, and integrations here.

## Commands

```bash
cd FLIXO-STUDIO
npm start        # http://127.0.0.1:3100
npm test         # node --test
```

Repository root `npm test` also runs these tests via `node --test` discovery.
CI (`.github/workflows/test.yml`) runs the root command on Node 20.

## Conventions

- ESM only (`"type": "module"`), Node 20+, zero third-party dependencies.
- Use `node:http`, `node:test`, and `node:assert/strict`.
- Keep the UI dependency-free: external CSS and ESM JS so the strict CSP holds.
- JSON errors are always `{ "ok": false, "error": "..." }`.
- Never log or return secrets; the studio needs none.
- Bind to `127.0.0.1` by default.

## Integration rule

`src/plans/service.js` imports `../../../FLIXO/film-pipeline.js`. Do not copy pipeline
logic into this project. If the pipeline needs a change, report it to the FLIXO project
owner instead of editing `FLIXO/`.

`test/studio.test.js` cross-checks advertised durations and scene bounds against the real
pipeline; update both sides deliberately if the pipeline changes.

## Current state

MVP scaffold: health, capabilities, create/read plan, scene prompt, studio UI, tests.
Out of scope: auth, durable storage, payments, video generation, deployment.

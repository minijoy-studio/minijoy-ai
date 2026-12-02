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
- Bind to `127.0.0.1` by default. A non-loopback bind requires `STUDIO_API_TOKEN`.
- When `STUDIO_API_TOKEN` is set, every `/api/studio/*` route requires a bearer
  token; `/health` stays public. Compare tokens with `timingSafeEqualString`.
- `POST` bodies must be `application/json`; keep the `readJson` guard.
- Keep the per-client rate limiter on `/api/studio/*` and the server timeout caps.
- Static files must stay inside `public/`; the server re-checks with `realpath`.
- Cap and sanitize public error text with `safeErrorMessage`.
- `TRUST_PROXY` stays false unless a trusted proxy strips client-supplied
  `X-Forwarded-For` headers.

## Integration rule

`src/plans/service.js` imports `../../../FLIXO/film-pipeline.js`. Do not copy pipeline
logic into this project. If the pipeline needs a change, report it to the FLIXO project
owner instead of editing `FLIXO/`.

`test/studio.test.js` cross-checks advertised durations and scene bounds against the real
pipeline; update both sides deliberately if the pipeline changes.
`test/security.test.js` covers auth, rate limiting, CSRF content-type checks, headers,
symlink containment, the binding guard, and error hygiene.

## Current state

MVP scaffold: health, capabilities, create/read plan, scene prompt, studio UI, tests.
Security controls: optional constant-time bearer auth, fail-closed non-loopback binding,
rate limiting, JSON-only POSTs, bounded bodies, security headers, timeouts, symlink-safe
static serving, and capped error text.
Out of scope: user accounts, durable storage, payments, video generation, deployment.

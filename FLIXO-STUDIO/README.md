# FLIXO AI Studio

Creation studio MVP for FLIXO: a browser UI plus a small HTTP API that turns a film brief
into a structured production plan.

The planning engine is **not copied**. `src/plans/service.js` imports
`../FLIXO/film-pipeline.js` from the sibling FLIXO project, so both stay on one
implementation.

Planning only: video, audio, editing, and export providers are not connected.

## Requirements

- Node.js 20 or newer (no npm dependencies)

## Run

```bash
cd FLIXO-STUDIO
npm start
# http://127.0.0.1:3100
```

Environment variables (all optional):

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address. A non-loopback host requires `STUDIO_API_TOKEN`. |
| `PORT` | `3100` | HTTP port. |
| `STUDIO_API_TOKEN` | empty | Bearer token required for every `/api/studio/*` route when set. |
| `MAX_BODY_BYTES` | `65536` | Request body cap. |
| `MAX_PLANS` | `200` | In-memory plan cap; oldest plans are evicted first. |
| `PLAN_TTL_MS` | `3600000` | Plan lifetime in memory. |
| `RATE_LIMIT_MAX` | `60` | API requests allowed per client per window. |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window in milliseconds. |
| `TRUST_PROXY` | `false` | Trust the first `X-Forwarded-For` address. Enable only behind a trusted proxy. |

For a token-protected local run:

```bash
STUDIO_API_TOKEN=change-me npm start
```

Enter the same token in the studio UI's **API access token** field, or send it as
`Authorization: Bearer <token>`. `/health` stays public for probes.

## Test

```bash
cd FLIXO-STUDIO
npm test
```

The root repository also runs these tests, because the root `npm test` uses
`node --test`, which discovers `FLIXO-STUDIO/test/*.test.js`.

## API

When `STUDIO_API_TOKEN` is set, every `/api/studio/*` request needs
`Authorization: Bearer <token>`. `/health` is always public.

### `GET /health`

```json
{
  "ok": true,
  "service": "FLIXO AI Studio",
  "version": "0.1.0",
  "status": "healthy",
  "mode": "planning-only",
  "pipeline": { "module": "FLIXO/film-pipeline.js", "schemaVersion": "1.0.0", "status": "imported" },
  "providers": { "video": "not-connected", "audio": "not-connected", "export": "not-connected" },
  "time": "2026-12-01T09:00:00.000Z"
}
```

### `GET /api/studio/capabilities`

Returns the supported durations, scene-length bounds, suggested genres, provider state,
and known limitations.

### `POST /api/studio/plans`

```bash
curl -sS -X POST http://127.0.0.1:3100/api/studio/plans \
  -H 'content-type: application/json' \
  -d '{
    "title": "The Last Signal",
    "premise": "A radio operator hears a voice from a town that no longer exists.",
    "genre": "Detective & Mystery",
    "durationMinutes": 5,
    "sceneSeconds": 15,
    "characters": [
      { "name": "Mara", "description": "A tired radio operator in her forties." }
    ]
  }'
```

Returns `201` with `{ "ok": true, "planId": "plan_...", "createdAt": "...", "plan": { ... } }`.

### `GET /api/studio/plans/:planId`

Returns the stored plan, or `404` when it is unknown or expired.

### `POST /api/studio/plans/:planId/scenes/:n/prompt`

```bash
curl -sS -X POST http://127.0.0.1:3100/api/studio/plans/plan_.../scenes/1/prompt \
  -H 'content-type: application/json' \
  -d '{ "action": "Mara tunes the dial.", "characterIds": ["char_1"] }'
```

Returns `{ "ok": true, "planId": "...", "sceneNumber": 1, "prompt": "..." }`.

## Layout

```
FLIXO-STUDIO/
├── MVP.md                 MVP scope, API contract, success criteria
├── AGENTS.md              project memory and conventions
├── public/                browser UI (HTML, CSS, ESM, favicon)
├── src/
│   ├── app.js             routing, static files, security headers
│   ├── capabilities.js    advertised studio limits
│   ├── config.js          environment configuration
│   ├── http.js            JSON responses, bounded body reader, errors
│   ├── security.js        token compare, rate limiter, binding guard, error hygiene
│   ├── server.js          entry point
│   └── plans/
│       ├── service.js     imports FLIXO/film-pipeline.js
│       └── store.js       in-memory plans with TTL and cap
└── test/
    ├── security.test.js   auth, rate limit, CSRF, headers, symlink, binding guard
    └── studio.test.js     real HTTP and pipeline-sync tests
```

## Security notes

- No secrets or provider credentials are used or required.
- `STUDIO_API_TOKEN` guards every `/api/studio/*` route with a constant-time
  bearer comparison. Binding to a non-loopback host without a token fails closed.
- API requests are rate limited per client (`429` with `Retry-After`); `/health`
  is exempt. `TRUST_PROXY` is opt-in because `X-Forwarded-For` is spoofable.
- `POST` bodies must use `Content-Type: application/json` (`415` otherwise), which
  blocks simple cross-site form posts.
- Request bodies are capped at 64 KiB and checked against `Content-Length` before
  buffering.
- Responses use `no-store`, `nosniff`, `DENY` framing, COOP/CORP, a restrictive
  `Permissions-Policy`, and a strict CSP for the UI.
- Static serving resolves symlinks and rejects any file outside `public/`.
- Validation errors are capped at 300 characters and stripped of control
  characters; unexpected errors return a generic message.
- Server timeouts and header caps limit slow-client resource use.
- The API has no user accounts or quotas. Keep it on loopback or put a trusted
  authenticating proxy in front of it. Use HTTPS if a token crosses a network.
- The UI keeps the token in `sessionStorage` for convenience; use HTTPS and avoid
  entering a token on an untrusted machine.

## Limitations

- Plans are in-memory and disappear on restart.
- No rendering or provider integration; `production.generationStatus` is `not_connected`.
- Single-process only.
- One shared API token, not per-user accounts; no billing or spend controls because
  no paid provider is connected.

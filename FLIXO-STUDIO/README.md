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
| `HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` only when a proxy is in front. |
| `PORT` | `3100` | HTTP port. |
| `MAX_BODY_BYTES` | `65536` | Request body cap. |
| `MAX_PLANS` | `200` | In-memory plan cap; oldest plans are evicted first. |
| `PLAN_TTL_MS` | `3600000` | Plan lifetime in memory. |

## Test

```bash
cd FLIXO-STUDIO
npm test
```

The root repository also runs these tests, because the root `npm test` uses
`node --test`, which discovers `FLIXO-STUDIO/test/*.test.js`.

## API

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
│   ├── server.js          entry point
│   └── plans/
│       ├── service.js     imports FLIXO/film-pipeline.js
│       └── store.js       in-memory plans with TTL and cap
└── test/studio.test.js    real HTTP and pipeline-sync tests
```

## Security notes

- No secrets or provider credentials are used or required.
- Request bodies are capped at 64 KiB; JSON shape is validated.
- Responses use `no-store`, `nosniff`, `DENY` framing, and a strict CSP for the UI.
- Static file serving rejects paths that escape `public/`.
- Unexpected errors return a generic message; input errors return validation text only.
- The API is unauthenticated and binds to loopback by default. Add authentication, rate
  limiting, and a real storage layer before exposing it publicly.

## Limitations

- Plans are in-memory and disappear on restart.
- No rendering or provider integration; `production.generationStatus` is `not_connected`.
- Single-process only.

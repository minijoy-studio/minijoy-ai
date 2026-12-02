# FLIXO AI Studio — MVP

Status: scaffolded and tested locally. Planning only; no video provider is connected.

## Problem

A creator with a film idea needs a structured production plan before spending money on
generation. FLIXO already has a planning engine (`FLIXO/film-pipeline.js`) but no studio
surface around it. The MVP gives that engine a browser UI and a small HTTP API so a brief
can become an inspectable, second-accurate plan.

## Target user

A FLIXO creator preparing a short film, trailer, or episodic story who wants to validate
structure and continuity before generation.

## In scope

1. **Creation studio UI** — a single page where the user enters a title, premise, genre,
   duration, scene length, and optional characters.
2. **Plan API** — creates a production plan through the existing FLIXO pipeline, stores it
   in memory, returns it, and builds per-scene prompts on demand.
3. **Health and capability endpoints** — machine-readable status plus the supported
   durations, scene-length bounds, suggested genres, and provider state.
4. **Validation and safe errors** — bounded request bodies, typed input errors, no stack
   traces or secrets in responses.
5. **API hardening** — optional constant-time bearer token, per-client rate limiting,
   JSON-only POST bodies, symlink-safe static serving, and fail-closed non-loopback binding.
6. **Automated tests** — real HTTP tests plus a cross-check that the studio's advertised
   limits match the imported pipeline.

## Out of scope

- Video, audio, editing, or export generation.
- Per-user accounts, billing, or quotas. A single optional bearer token guards the
  API, and any non-loopback bind requires it.
- Durable storage (plans live in process memory and expire after one hour).
- Public deployment or production CORS policy.
- Copying pipeline logic. The studio imports `FLIXO/film-pipeline.js` directly.

## API contract

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Liveness, version, pipeline and provider status. Public. |
| `GET` | `/api/studio/capabilities` | Supported durations, scene bounds, genres, limitations. |
| `POST` | `/api/studio/plans` | Create and store a plan. Body: film brief. Returns `201` with `planId` and `plan`. |
| `GET` | `/api/studio/plans/:planId` | Read a stored plan. |
| `POST` | `/api/studio/plans/:planId/scenes/:n/prompt` | Build a scene prompt, with optional `location`, `action`, `visualPrompt`, `continuityNotes`, `characterIds` overrides. |

Errors are JSON: `{ "ok": false, "error": "..." }` with `400` (input), `404` (unknown
plan or scene), `405` (method), `413` (body too large), or `500` (unexpected).

## Architecture

```
public/ (browser UI)  ->  src/app.js (routing, static, security headers)
                              |-> src/plans/service.js  -> ../../../FLIXO/film-pipeline.js
                              |-> src/plans/store.js    (in-memory, TTL + cap)
                              |-> src/capabilities.js   (declared limits)
                              |-> src/http.js           (JSON, bounded body, errors)
src/server.js (entry point)
```

No third-party dependencies. Node 20+, ESM, built-in `node:http`.

## Success criteria

- `GET /health` returns `200` and identifies the pipeline as imported.
- A valid brief returns `201`, the scene durations sum exactly to the requested total, and
  the plan can be read back by ID.
- Invalid input returns `400` without leaking internals; oversized bodies return `413`.
- A scene prompt contains the film title, scene position, duration, and continuity
  instruction, and includes selected character continuity.
- `npm test` passes from both `FLIXO-STUDIO/` and the repository root.

## Next steps

1. Add durable storage and user-scoped access before exposing plans beyond one process.
2. Add authentication and quotas before any paid provider integration.
3. Add a generation adapter that consumes approved scene prompts and records provider
   cost, status, and output.
4. Replace in-memory limits with deployment-appropriate rate limiting.

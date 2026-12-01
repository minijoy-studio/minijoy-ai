# Cross-project adoption request: shared backend helpers

Filed by: Backend/API specialist
Scope: `platform/backend/`
Status: helpers implemented and tested; no project directory has been modified.

Each project server currently carries its own JSON reader, response helper and
error handling. This request proposes replacing those local copies with
`platform/backend/` so body limits, validation and error redaction stay
consistent across all eight projects.

## Compatibility contract

- The error envelope remains `{ ok: false, error: <string> }`.
- `code` and optional `details` are additive fields; existing clients that read
  only `error` keep working.
- Success response shapes are unchanged; `sendJson`/`jsonResponse` only set
  `content-type` and `cache-control: no-store`.
- Status codes are preserved: 400 validation, 401/403 auth, 404 route, 413 body
  limit, 415 content type, 5xx internal.
- No new runtime dependencies. Node >= 20 and Cloudflare Workers are supported.

## Project requests

### 1. Root `worker.js` (MINIJOY API)

Current local helpers: `json()`, `authorized()`, `validPrompt()`, direct
`request.json()`.

Proposed changes:

- Replace `request.json()` with
  `readJsonRequest(request, { maxBytes: 32 * 1024, requireObject: true })`.
  Today an oversized body is buffered without a limit.
- Replace `validPrompt()` with
  `text(body.prompt, { field: "prompt", maxBytes: 2048 })`.
- Replace the `negativePrompt` byte check with
  `optionalText(body.negativePrompt, { field: "negativePrompt", maxBytes: 2048 })`.
- Replace the `imageUrl` check with
  `httpsUrl(body.imageUrl, { field: "imageUrl", max: 4096 })`.
- Replace resolution, duration, style, thinking-type and aspect-ratio checks
  with `enumValueOr` / `integer` and keep the existing defaults.
- Replace `json({ ok: false, ... }, status)` calls with `errorResponse(error)`.
  Keep `authorized()` and the current CORS handling local.
- Provider failures currently forward `data.detail || data.message || data.error`
  to the caller. That can expose upstream payloads. Propose
  `new ApiError("Video provider rejected the request.", { status: 502, cause: data })`
  and let `errorResponse` redact it, or map known provider 4xx codes to explicit
  public messages.
- Keep the `FAL_API_KEY is not configured` response deliberate by throwing
  `new ApiError("FAL_API_KEY is not configured", { status: 500, expose: true })`.

Acceptance: existing `test/worker.test.js` cases still pass, plus new cases for
413, 415, malformed JSON and redacted provider errors.

### 2. Root `server.js` (Node proxy and static server)

Current local helpers: `readBody()` with a hard-coded 2 MiB limit, `send()`.

Proposed changes:

- Replace `readBody()` with
  `readBodyBytes(request, { maxBytes: 2 * 1024 * 1024 })`. The helper rejects an
  oversized `Content-Length` before reading and stops streaming at the limit.
- Replace the catch block with `sendErrorResponse(response, error)`. The current
  code special-cases the error message string; `PayloadTooLargeError` carries
  the 413 status directly.
- Replace `send()` with `sendJson()` for JSON responses. Keep the static file
  and media branches as they are.

Acceptance: `GET /`, `/videos/*` and `/api/*` proxy behaviour is unchanged;
oversized proxied bodies still return 413.

### 3. `FLIXO/api.js` (FLIXO AI server)

Current local helpers: `readJson()`, `sendJson()`, status-code mapping on error.

Proposed changes:

- Replace `readJson(request)` with
  `readJsonBody(request, { maxBytes: 64 * 1024, requireObject: true })`.
- Replace `sendJson()` with the shared `sendJson()`.
- Keep domain errors from `createFilmPlan` but translate them at the HTTP
  boundary: `TypeError`/`RangeError` messages are authored and safe, so wrap
  them as `new ValidationError(error.message)`; any other error becomes a
  generic 500 through `sendErrorResponse`.
- Keep the 501 and 404 responses unchanged.

Acceptance: `POST /api/films/plan` returns the same 201 plan payload; invalid
input returns 400 with `details`; unexpected errors are logged and redacted.

### 4. `FLIXO100/command-center/worker.js` (FLIXO Command Center)

Current local helpers: `json()`, `readBody()` using `raw.length > MAX_BODY`.

Proposed changes:

- Replace `readBody()` with
  `readJsonRequest(request, { maxBytes: 12000, requireObject: true })`.
  `raw.length` counts UTF-16 code units, so multi-byte payloads can currently
  exceed the intended byte budget; the shared reader counts bytes.
- Replace the catch-all
  `String(error?.message || error)` response with `errorResponse(error)`. The
  current code echoes unexpected internal messages to the caller.
- Keep `corsHeaders()` and `authorized()` local; CORS is project policy.
- Deliberate provider/configuration failures should be thrown as
  `ApiError(message, { status: 503, expose: true })` so they remain visible.

Acceptance: `/api/health`, `/api/command` and `/api/execute` keep their current
success shapes; 401, 403 and 404 behaviour is unchanged; unexpected errors are
redacted.

### 5. Projects without a server yet

`FLIXO-MASTER`, `MINIJOY`, `PHONE-AI`, `FLIXO100/router.js`, `FLIXO100/brain.js`
and `FLIXO100/director.js` have no HTTP server to migrate. When one is added,
use `readJsonBody`/`readJsonRequest`, the field validators and
`sendErrorResponse`/`errorResponse` from the start.

## Adoption checklist

1. Import from the repository path relative to the entry file: root files use
   `./platform/backend/index.js`, `FLIXO/` uses `../platform/backend/index.js`,
   and `FLIXO100/command-center/` uses `../../platform/backend/index.js`.
2. Confirm the bundler includes the shared files. For Wrangler, verify that the
   worker entry can import a path outside its own directory; if the deployment
   root forbids it, raise a follow-up request instead of copying the code.
3. Keep the project's auth and CORS code; only replace body reading, response
   writing and error serialization.
4. Add route tests for 400, 413, 415, 500 redaction and the existing success
   shape.
5. Run `npm test` from the repository root before opening the PR.

## Follow-ups not included in this request

- Shared CORS policy helper.
- Shared auth middleware or token verification.
- Rate limiting and per-user quotas.
- Shared request-id logging and structured log adapter.

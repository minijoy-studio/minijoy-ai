# Shared backend helpers

Reusable server-side helpers for the FLIXO/MINIJOY project servers. They are
runtime-neutral where possible and support both Node.js `http` servers and
fetch-style runtimes such as Cloudflare Workers.

Status: extracted and tested here; project servers still use their local copies.
See [ADOPTION.md](./ADOPTION.md) for the per-project adoption request.

## Modules

| Module | Exports | Purpose |
| --- | --- | --- |
| `bytes.js` | `utf8Length` | UTF-8 byte length for limits expressed in bytes. |
| `errors.js` | `ApiError`, `ValidationError`, `BadRequestError`, `UnauthorizedError`, `ForbiddenError`, `NotFoundError`, `PayloadTooLargeError`, `UnsupportedMediaTypeError`, `toErrorResponse`, `errorResponse`, `sendErrorResponse` | Typed HTTP errors and client-safe error envelopes. |
| `http.js` | `JSON_CONTENT_TYPE`, `jsonHeaders`, `sendJson`, `jsonResponse` | JSON responses with `no-store` caching. |
| `json-body.js` | `DEFAULT_MAX_JSON_BYTES`, `isJsonContentType`, `readBodyBytes`, `readJsonBody`, `readJsonRequest` | Byte-limited request body reading for Node and fetch runtimes. |
| `validation.js` | `text`, `optionalText`, `integer`, `optionalInteger`, `boolean`, `enumValue`, `enumValueOr`, `httpsUrl`, `plainObject`, `assertValid` | Field validation that produces one `ValidationError`. |
| `index.js` | all of the above | Barrel import for project servers. |

## Node.js usage

```js
import {
  assertValid,
  integer,
  readJsonBody,
  sendErrorResponse,
  sendJson,
  text,
} from "../platform/backend/index.js";

async function handleGenerate(request, response) {
  try {
    const body = await readJsonBody(request, {
      maxBytes: 32 * 1024,
      requireObject: true,
    });

    const issues = [];
    const prompt = text(body.prompt, { field: "prompt", maxBytes: 2048 }, issues);
    const duration = integer(body.duration, { field: "duration", min: 1, max: 15 }, issues);
    assertValid(issues);

    sendJson(response, 202, { ok: true, prompt, duration });
  } catch (error) {
    sendErrorResponse(response, error);
  }
}
```

## Cloudflare Worker usage

```js
import {
  errorResponse,
  integer,
  jsonResponse,
  readJsonRequest,
  text,
} from "../../platform/backend/index.js";

export default {
  async fetch(request) {
    try {
      const body = await readJsonRequest(request, {
        maxBytes: 32 * 1024,
        requireObject: true,
      });
      const prompt = text(body.prompt, { field: "prompt", maxBytes: 2048 });
      return jsonResponse({ ok: true, prompt }, 202);
    } catch (error) {
      return errorResponse(error);
    }
  },
};
```

## Behaviour contract

### Body limits

- Limits are enforced in UTF-8 bytes, never JavaScript string length.
- A declared `Content-Length` above the limit is rejected before reading.
- Streaming bodies are counted as they arrive and cancelled as soon as the
  limit is crossed, so a large upload is never fully buffered.
- Non-`identity` `Content-Encoding` is rejected by default to prevent compressed
  bodies from bypassing the byte limit. Pass `rejectEncoded: false` only when a
  trusted caller sends compressed JSON.
- Invalid UTF-8, malformed JSON and empty bodies produce a 400. Empty bodies are
  accepted only with `allowEmpty: true`.
- `Content-Type` must be `application/json` or an `application/*+json` media
  type for non-empty bodies. Pass `requireJsonContentType: false` for legacy
  callers.
- `readBodyBytes` applies the same limits to raw proxy bodies that are forwarded
  without parsing.
- Default limit is 64 KiB (`DEFAULT_MAX_JSON_BYTES`).

### Error responses

The response shape stays compatible with the existing project APIs:

```json
{
  "ok": false,
  "error": "prompt is required.",
  "code": "validation_error",
  "details": [{ "field": "prompt", "message": "prompt is required." }]
}
```

- `error` is always a string. `code` and `details` are additive fields.
- 4xx `ApiError` messages are public and returned as written.
- 5xx `ApiError` messages and all non-`ApiError` values are replaced with
  `Internal server error.` The original value is passed to `logger.error` for
  server-side diagnostics. `cause`, `stack` and arbitrary error properties are
  never serialized.
- `details` are limited to 20 entries, 100 characters per field name and 200
  characters per message, and only string values are copied.
- Logging failures cannot change the HTTP response.
- 413 responses set `Connection: close` on Node.

### Validation

- Validators throw a single `ValidationError` by default, or collect issues into
  an array passed as the third argument. `assertValid(issues)` then throws one
  400 containing every issue.
- `text` trims by default, enforces character and byte limits, and accepts a
  pattern. `httpsUrl` requires `https:`, rejects embedded credentials, and can
  restrict the hostname.
- Validators never echo the rejected caller value in a message.

## Tests

The repository test command discovers these tests:

```bash
npm test
```

Test coverage includes byte-accurate limits, UTF-8 and BOM handling, content-type
and encoding rejection, early `Content-Length` rejection, aborted streams,
already-consumed bodies, issue aggregation, error redaction, logger failures and
a real HTTP server integration test.

## Non-goals

Authentication, authorization, CORS policy, routing, rate limiting and quotas
stay in the project servers. CORS is a candidate for a later shared helper.

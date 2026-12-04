# FLIXO Command Center API

Deploy this directory as a separate Cloudflare Worker. Do not replace the MINIJOY Worker.

## Secrets and variables

Set these in Cloudflare Worker Settings → Variables and Secrets:

- Secret `FLIXO_OWNER_TOKEN`: generate a long random token (at least 32 characters).
- Secret `FLIXO_AI_API_KEY`: API key from the chosen model provider.
- Variable `FLIXO_AI_API_URL`: OpenAI Responses API URL: `https://api.openai.com/v1/responses`.
- Variable `FLIXO_AI_MODEL`: model name supported by that provider.
- Optional variable `FLIXO_ALLOWED_ORIGINS`: comma-separated exact website origins. Same-origin requests are allowed automatically.

Never commit the secrets or put them in the browser.

## Endpoints

- `GET /api/health` — reports whether configuration is present (does not reveal secrets).
- `POST /api/command` — owner-authenticated AI Director proposal.
- `POST /api/execute` — owner-authenticated execution of one of the two specialist draft workflows; requires explicit `approval: true`.

All requests that create plans or run a specialist require `Authorization: Bearer <FLIXO_OWNER_TOKEN>`.

## Security controls (reviewed 2026-12-01)

- **Owner token.** Compared in constant time. A token shorter than 32 characters is treated as
  not configured, so the Worker fails closed (401) instead of accepting a weak secret.
- **`/api/health`.** Public by design and returns flags only (`aiConfigured`,
  `ownerAuthConfigured`). It never returns a secret value.
- **CORS.** Exact-origin matching only. `FLIXO_ALLOWED_ORIGINS` must contain bare origins such as
  `https://owner.example.com`. Wildcards (`*`), paths, queries and non-`http(s)` entries are
  dropped, so a misconfiguration fails closed rather than opening the API. Requests from the
  Worker's own origin are allowed; `Access-Control-Allow-Credentials` is deliberately not set
  because the token travels in the `Authorization` header, not in a cookie.
- **Error output.** Upstream provider bodies are never forwarded. Provider failures return a fixed
  message plus `httpStatus`; unexpected exceptions are redacted (configured secret values and
  `sk-`/bearer/opaque-token patterns become `[redacted]`) and truncated to 300 characters.
- **Request limits.** JSON bodies over 12,000 bytes are rejected before parsing; only `POST` on
  `/api/command` and `/api/execute` is routable.
- **Response headers.** `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`.

### Known gaps (not implemented here)

- No rate limiting or auth-failure audit log. Add a Cloudflare WAF rate-limiting rule for
  `/api/command` and `/api/execute` before public exposure; per-isolate counters are unreliable.
- Token rotation is manual: replace `FLIXO_OWNER_TOKEN` in Worker settings and in the operator's
  client.
- The static page in this directory is not served by this Worker; deploy it on a host you control
  and add that exact origin to `FLIXO_ALLOWED_ORIGINS`.

## Important limitations

- The API creates AI-generated drafts for owner review only.
- It does not find/contact customers, publish posts, take payments, or guarantee revenue.
- No durable task database, job queue, billing, or customer accounts are included yet.
- Use HTTPS. Keep the owner token private and rotate it if exposed.

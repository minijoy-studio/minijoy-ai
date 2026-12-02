# MINIJOY AI

AI-powered platform for creating animated videos and films.

## API backend

This repository contains a Cloudflare Worker API that submits PixVerse V6 video jobs through fal.ai.

### Required Cloudflare Worker secrets

Configure these as **Worker Secrets** (not plain variables):

- `FAL_API_KEY` — API key from your fal.ai account.
- `MINIJOY_API_SECRET` — a long, random secret used by trusted MINIJOY clients when calling this API.
- `MINIJOY_USER_TOKEN_SECRET` — a long, random HS256 key (32+ characters) used to verify end-user JWTs.

Optional variables (set in `wrangler.toml` or the dashboard):

- `MINIJOY_TOKEN_ISSUER` — expected `iss` claim (default `minijoy-ai`).
- `MINIJOY_TOKEN_AUDIENCE` — expected `aud` claim (default `minijoy-api`).
- `MINIJOY_ALLOWED_ORIGINS` — comma-separated exact browser origins for CORS. No wildcards. Aliases: `ALLOWED_ORIGINS`, `CORS_ALLOWED_ORIGINS`.
- `RATE_LIMIT_MAX` — requests per window per client (default `30`).
- `RATE_LIMIT_WINDOW_MS` — rate-limit window in milliseconds (default `60000`).
- `MAX_BODY_BYTES` — JSON body cap for `/api/*` (default `65536`).
- `MINIJOY_ENV` — set to `production` to refuse a shared secret shorter than 32 characters.

Never place any secret in browser or mobile-app source code, GitHub, or a public message.

### Deploy

The Worker entry point is `worker.js`; deployment settings are in `wrangler.toml`.

With Wrangler installed and authenticated:

```bash
npx wrangler secret put FAL_API_KEY
npx wrangler secret put MINIJOY_API_SECRET
npx wrangler secret put MINIJOY_USER_TOKEN_SECRET
npx wrangler deploy
```

### Authentication

`GET /health` is public. Every other route requires one of two credentials:

1. **Trusted service callers** send `x-minijoy-secret: <MINIJOY_API_SECRET>`.
   Use this only from a server you control. Never ship it to a browser or app.
2. **End users** send `Authorization: Bearer <JWT>`. The token is signed by your
   identity service with HS256 using `MINIJOY_USER_TOKEN_SECRET`. The Worker
   validates the signature and these claims:

   - `iss` — must equal `MINIJOY_TOKEN_ISSUER`.
   - `aud` — must equal `MINIJOY_TOKEN_AUDIENCE` (a string or an array containing it).
   - `sub` — the end-user identifier; required.
   - `exp` — expiry in seconds; required and must be in the future.
   - `nbf` / `iat` — optional; rejected if they are more than 60 seconds in the future.
   - `scope` — space-separated permissions, or `scp` as an array:
     - `video:generate` — `POST /api/generate`
     - `video:read` — `GET /api/status/:requestId`, `GET /api/result/:requestId`

   Keep user tokens short-lived (minutes, not days). The Worker rejects tokens
   that are unsigned, use `alg: none`, or are signed with a key shorter than 32
   characters.

### CORS

The Worker never sends `Access-Control-Allow-Origin: *`. It reflects only
same-origin requests and the exact origins listed in `MINIJOY_ALLOWED_ORIGINS`
(aliases: `ALLOWED_ORIGINS`, `CORS_ALLOWED_ORIGINS`). Requests from any other
origin receive `403 Origin not allowed`.

### Hardening

- **Rate limits.** `/api/*` is limited per client before authentication, keyed by
  `CF-Connecting-IP`, then the first `X-Forwarded-For` hop. A limited request
  returns `429` with `Retry-After`. The in-isolate buckets are per Worker isolate;
  production needs Durable Objects, KV, or Cloudflare's rate-limiting product for
  a shared limit. Deploy behind a proxy that overwrites `X-Forwarded-For`; a
  client-supplied value can otherwise bypass per-IP limits.
- **Body cap.** JSON bodies over `MAX_BODY_BYTES` are rejected with `413` before
  parsing or any provider call.
- **Image SSRF.** `imageUrl` must be a public HTTPS URL. Loopback, private,
  link-local, CGNAT, multicast, metadata hostnames, integer/hex/short IPv4 forms,
  IPv6 literals, embedded credentials, and non-443 ports are rejected. DNS
  rebinding cannot be closed by string checks; the provider performs the fetch.
- **Queue URL binding.** Client-supplied `statusUrl`/`responseUrl` values are used
  only when their path matches the canonical model path and request ID; otherwise
  the Worker falls back to the canonical fal URL.
- **Error hygiene.** Provider error bodies are never echoed back; the Worker
  returns a generic message plus the upstream status.
- **Headers.** JSON responses carry `x-content-type-options: nosniff`,
  `referrer-policy: no-referrer`, and `x-frame-options: DENY`.

### Routes

- `GET /health` — public health check.
- `POST /api/generate` — submit a video job.
- `GET /api/status/:requestId?model=<model-id>` — check queue status.
- `GET /api/result/:requestId?model=<model-id>` — fetch completed output.

All routes except `/health` require either `Authorization: Bearer <JWT>` (end users) or the `x-minijoy-secret` header (trusted services).

Example text-to-video request:

```json
{
  "mode": "text-to-video",
  "prompt": "A friendly brown teddy bear in a yellow shirt explores a bright forest with a little grey elephant",
  "duration": 5,
  "resolution": "720p",
  "aspectRatio": "16:9",
  "generateAudio": true,
  "multiClip": false,
  "style": "3d_animation"
}
```

The generate route returns a `requestId` and the selected `model`. Pass that exact model ID as the `model` query parameter when checking status and retrieving the result.

A successful result contains the PixVerse output object, including `video.url`.

## Important

The code in GitHub is prepared for deployment; it is not live until deployed to Cloudflare and configured with all three secrets. A successful `/health` response alone does not prove fal.ai generation is configured.

`server.js` is a small Node proxy used by the Railway deployment. It no longer injects `MINIJOY_API_SECRET` for every `/api/` request:

- A caller-supplied `x-minijoy-secret` or `Authorization` header is forwarded unchanged.
- The server-side secret is injected only when `Sec-Fetch-Site: same-origin` and the `Origin` is the server's own origin (or an allowlisted origin). This keeps the first-party UI working without opening the API to arbitrary websites.
- Anonymous cross-origin callers receive `401`.
- `/api/*` is rate limited in-process, bodies over `MAX_BODY_BYTES` get `413`, forwarded headers are allowlisted, and responses carry the security headers above.

Set `PUBLIC_ORIGIN` to the exact public origin (for example `https://minijoy.example`) so same-origin detection does not depend on the `Host` header. Set `NODE_ENV=production` to refuse to start with a shared secret shorter than 32 characters.

The same-origin check uses browser-set headers that a non-browser client can forge. It stops cross-site browser abuse but is not user authentication; short-lived user JWTs remain the launch requirement.

### QA verification

Independent QA branch `qa/minijoy-ai-b-audit` adds regression coverage for the Worker, the Node proxy, FLIXO film planning, and the FLIXO Command Center:

```text
$ npm test
ℹ tests 118
ℹ pass 117
ℹ fail 0
ℹ todo 1

$ npm run test:security
ℹ tests 21
ℹ pass 21
ℹ fail 0

$ npm run test:qa
ℹ tests 43
ℹ pass 42
ℹ fail 0
ℹ todo 1
```

The todo tracks the residual `server.js` header-spoofing issue above. QA also added case-insensitive JWT `typ` and array `scope` handling, DNS-rebinding host suffixes for `imageUrl`, command-center body/auth hardening, film-plan input validation, and the missing ADR-0001 registry entries.

### Not yet implemented

- **Token issuance / login.** The Worker and the Node front door validate user JWTs but do not issue them. A separate identity service or login endpoint must mint short-lived tokens with `MINIJOY_USER_TOKEN_SECRET`.
- **Job ownership.** `video:read` tokens can read any request ID they know. Binding jobs to the token `sub` requires durable storage (KV or D1).
- **Shared rate-limit storage.** In-process buckets do not span Worker isolates or multiple Railway instances; use Durable Objects, KV, or Cloudflare's rate limiter.
- **DNS rebinding for `imageUrl`.** String validation blocks known private and metadata forms, but only a provider-side fetch or a CDN allowlist closes DNS rebinding.

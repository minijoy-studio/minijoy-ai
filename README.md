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
- `MINIJOY_ALLOWED_ORIGINS` — comma-separated exact browser origins for CORS. No wildcards.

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
same-origin requests and the exact origins listed in `MINIJOY_ALLOWED_ORIGINS`.
Requests from any other origin receive `403 Origin not allowed`.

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

`server.js` is a small Node proxy used by the Railway deployment. It currently injects `MINIJOY_API_SECRET` for every `/api/` request, which means it acts as an unauthenticated gateway. Before exposing that deployment to the public, either authenticate users in `server.js` and forward their `Authorization` header, or stop injecting the shared secret and require user JWTs end to end.

### Not yet implemented

- **Token issuance / login.** The Worker validates user JWTs but does not issue them. A separate identity service or login endpoint must mint short-lived tokens with `MINIJOY_USER_TOKEN_SECRET`.
- **Job ownership.** `video:read` tokens can read any request ID they know. Binding jobs to the token `sub` requires durable storage (KV or D1).
- **Rate limits and per-user quotas.** These are not implemented yet.

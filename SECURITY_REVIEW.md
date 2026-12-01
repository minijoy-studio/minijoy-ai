# MINIJOY AI — Security Review of `worker.js` and `server.js`

- Date: 2026-12-01
- Reviewer: minijoy-ai-B (QA / security role)
- Branch: `agent/minijoy-ai-b`
- Scope: `worker.js`, `server.js`, `index.html` call paths, `wrangler.toml`, `railway.json`
- Method: static review, runtime probes against both entry points, and executable
  regression tests in `test/security.worker.test.js` and
  `test/security.server.test.js`.

No live fal.ai or Cloudflare credentials were used. All provider calls were
stubbed. No secret values appear in this document or in the tests.

## Result

The current code fails **17 of 28** tests. The 7 pre-existing tests still pass.
Every failing test maps to a finding below. The suite is intentionally red until
the fixes land; it is the acceptance gate for the remediation.

## Findings

| ID | Severity | Area | Finding | Failing test |
|----|----------|------|---------|--------------|
| F1 | Critical | Secret injection | `server.js` deletes the caller's `x-minijoy-secret` and injects `MINIJOY_API_SECRET` for **every** `/api/*` request. The shared secret therefore authenticates nobody, and the public Railway URL is an open, paid fal.ai proxy. | `server: unauthenticated /api/generate is rejected`; `server: a client-supplied wrong secret is not silently replaced`; `server: unauthenticated status polling is rejected` |
| F2 | High | CORS | Both entry points return `access-control-allow-origin: *` on preflight and on API responses, and advertise `x-minijoy-secret` in `access-control-allow-headers`. Any website can script calls in a visitor's browser and read the responses. | 4 worker CORS tests + 3 server CORS tests |
| F3 | High | Rate limits | No rate limiting exists in either entry point. 40 sequential generate calls all returned `202`. A single client can burn fal.ai credit and Railway capacity. | `rate limit: generate burst...`; `rate limit: status polling...`; `server: authenticated burst is rate limited` |
| F4 | Medium | SSRF | `imageUrl` only requires an `https://` prefix. Loopback, RFC1918, link-local, IPv6 loopback, cloud metadata hostnames, integer/hex/short IP encodings, and URLs with embedded credentials are all accepted and forwarded to fal.ai. | `SSRF: image-to-video rejects private, loopback, metadata and credential URLs` |
| F5 | Medium | SSRF / key abuse | `statusUrl` and `responseUrl` are validated only for host `queue.fal.run` and presence of the request ID. A caller can point them at an unrelated fal model path (`/fal-ai/flux/requests/<id>/status`), and the worker will use MINIJOY's fal key against that endpoint. | `SSRF: status URL must stay bound to the selected model endpoint` |
| F6 | Medium | DoS | The worker parses JSON bodies with no size cap. A 512 KiB body was accepted and forwarded. `server.js` caps at 2 MiB, but the Worker route is reachable directly. | `request size: oversized JSON bodies are rejected with 413` |
| F7 | Medium | Error hygiene | Provider error text (`data.detail` / `message` / `error`) is returned verbatim. The probe showed the configured fal key echoed back in the response body when the provider reported it. | `errors: provider details are not echoed verbatim` |
| F8 | Low | Auth | Shared-secret comparison uses `===` (timing-variable). There is no minimum secret length or entropy check. | Not directly testable; see remediation contract |
| F9 | Low | Headers | HTML responses have no `x-content-type-options`, `referrer-policy`, frame-ancestors/CSP. `server.js` also accepts arbitrary forwarded headers. | Not directly testable; see remediation contract |
| F10 | Info | Static files | `/videos/*` is unauthenticated. The existing traversal guard (`resolve` + `startsWith(ROOT + sep)`) works; the regression test passes. | `guard: /videos path traversal stays blocked` (passing) |
| F11 | Info | Host header | `server.js` builds the request URL from `req.headers.host`. Routing uses only the path, so this is not currently exploitable, but it should be pinned to a configured origin. | Not directly testable |

The repository's own `AUDIT.md` already calls for exact-origin CORS, rate limits,
and real user tokens before launch. F1–F3 are the code-level realization of that
gap, not a new product decision.

## Remediation contract (what the tests require)

Environment variables:

- `ALLOWED_ORIGINS` (or `CORS_ALLOWED_ORIGINS`): comma-separated exact origins.
  Unset means **no** CORS grant (fail closed).
- `RATE_LIMIT_MAX`: requests per window per client, default `30`.
- `RATE_LIMIT_WINDOW_MS`: window length, default `60000`.
- `MAX_BODY_BYTES`: JSON body cap for `/api/*`, default `65536`.

Behavior:

1. **Secret injection (F1).** Do not inject the secret for anonymous callers.
   - Trusted server-to-server callers: forward `x-minijoy-secret` unchanged and
     return `401` when it is missing or wrong.
   - Browser callers: accept only when `Origin` is in the allowlist (and, as
     defense in depth, `Sec-Fetch-Site` is `same-origin`), then inject the secret
     server-side.
   - Missing or untrusted context: `401`/`403`. Never replace a caller-supplied
     wrong secret with the real one.
   - This is a minimum. Real user authentication with short-lived tokens remains
     a launch blocker per `AUDIT.md`.
2. **CORS (F2).** Echo the exact allowed origin, set `Vary: Origin`, and never
   emit `*`. Disallowed origins get no `access-control-allow-origin` (or `403`).
   Preflight returns `204` only for allowed origins.
3. **Rate limits (F3).** Apply to all `/api/*` routes, before auth, keyed by
   `CF-Connecting-IP`, then the first `X-Forwarded-For` hop, then the socket
   address. Return `429` with `Retry-After`. In-process state is acceptable for
   tests; production Workers need Durable Objects, KV, or Cloudflare's rate
   limiting product because isolates are not shared.
4. **SSRF (F4).** Reject non-HTTPS URLs, credentials, non-443 ports, and any host
   that is loopback, private, link-local, ULA, multicast, unspecified, or a
   known metadata name. Reject integer/hex/octal/short IPv4 encodings and
   bracketed IPv6 special ranges. String checks cannot stop DNS rebinding; the
   provider performs the fetch, so residual risk remains. An allowlist of
   trusted CDN hosts is the stronger option.
5. **Queue URL binding (F5).** Derive the canonical path from the selected model
   and request ID (`/{owner}/{app}/requests/{id}` and `.../status`). Accept a
   client-supplied URL only when its path matches that canonical path; otherwise
   use the canonical fallback or return `400`.
6. **Body limit (F6).** Reject `/api/*` JSON bodies over `MAX_BODY_BYTES` with
   `413`, before parsing and before any provider call. Check both
   `Content-Length` and the actual byte count.
7. **Error hygiene (F7).** Return a generic provider error and the upstream
   status. Log sanitized details server-side. Never return the provider body,
   the fal key, or request IDs that are not needed by the client.
8. **Secret handling (F8).** Compare with a constant-time primitive
   (`crypto.subtle.timingSafeEqual` in the Worker, `crypto.timingSafeEqual` in
   Node) and refuse to start or authorize when the secret is shorter than 32
   characters.
9. **Headers (F9).** Add `x-content-type-options: nosniff`,
   `referrer-policy: no-referrer`, and a frame/CSP policy. Pin the `Host` used by
   `server.js` to a configured origin.

## Verification

Run:

```bash
npm test
npm run test:security
```

Current result on `main` (before fixes):

```text
ℹ tests 28
ℹ pass 11
ℹ fail 17
```

After remediation, all 28 must pass, including the 7 pre-existing tests.

## Blockers

1. **A's fixes are not available.** No `agent/minijoy-ai-a` branch or PR exists
   as of this review, so the fixes cannot be verified. The 17 security tests
   remain red by design.
2. **Real user authentication is still missing.** Origin checks plus rate limits
   reduce abuse but are not user authentication. A public launch still needs
   short-lived user tokens and per-user quotas (`AUDIT.md` release blocker).
3. **Production rate-limit storage is undecided.** In-memory limits do not span
   Cloudflare isolates or multiple Railway instances. Choose Durable Objects, KV,
   Cloudflare rate limiting, or a shared store.
4. **DNS rebinding for `imageUrl` cannot be closed by string validation.** Decide
   whether to accept the residual provider-side risk or enforce a CDN allowlist.

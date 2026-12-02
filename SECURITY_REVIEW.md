# MINIJOY AI — Security Review of `worker.js` and `server.js`

- Date: 2026-12-01
- Reviewer: minijoy-ai-B (independent QA / security role)
- QA branch: `qa/minijoy-ai-b-audit`, stacked on A's `agent/minijoy-ai-a` (`39adae1`)
- Scope: `worker.js`, `server.js`, `index.html` call paths, `wrangler.toml`,
  `FLIXO/film-pipeline.js`, `FLIXO100/command-center/worker.js`,
  `FLIXO100/brain.js`
- Method: static review, runtime probes against both entry points, and executable
  regression tests. No live fal.ai or Cloudflare credentials were used; provider
  calls are stubbed. No secret values appear in this document or in the tests.

## Result

Baseline on `main` (`33bf512`): **17 of 28** security tests failed. That was the
acceptance gate for the original findings.

A's current branch (`39adae1`, "Harden Worker and Node front door against quota
abuse") adds its own hardening suite. On the QA branch:

```text
$ npm test
ℹ tests 118
ℹ pass 117
ℹ fail 0
ℹ todo 1
```

The single todo is intentional: the Node proxy's header-based same-origin check
is still spoofable by a non-browser client. Real user authentication is the
remaining launch blocker.

## Findings and status

| ID | Severity | Area | Finding | Status on QA branch |
|----|----------|------|---------|---------------------|
| F1 | Critical | Secret injection | `server.js` originally injected `MINIJOY_API_SECRET` for every `/api/*` request, turning the public Railway URL into an unauthenticated fal.ai proxy. | **Mitigated, not closed.** A requires `Sec-Fetch-Site: same-origin` and a matching/allowlisted `Origin` before injecting. A direct client can still forge those headers. Real user JWTs or no server-side injection are required. Tracked by `test.todo`. |
| F2 | High | CORS | Both entry points emitted `access-control-allow-origin: *` and advertised the secret header. | Fixed. Exact-origin reflection, `Vary: Origin`, fail-closed, `403` for disallowed Worker origins, no wildcard on the Node proxy. |
| F3 | High | Rate limits | No rate limiting existed; a client could burn fal.ai credit and Railway capacity. | Fixed in-process on both entry points (`429` + `Retry-After`). Production still needs shared storage (Durable Objects, KV, Cloudflare rate limiting, or a shared store). |
| F4 | Medium | SSRF | `imageUrl` accepted loopback, private, link-local, metadata, integer/hex/short IPv4, IPv6 loopback, credentials, and non-443 ports. | Fixed. QA adds `.home.arpa`, `.nip.io`, `.sslip.io`, `.xip.io`, `.lvh.me`, and `.localtest.me` to the blocked suffixes. DNS rebinding remains a provider-side residual. |
| F5 | Medium | SSRF / key abuse | `statusUrl`/`responseUrl` only had to contain the request ID and use `queue.fal.run`; another fal model path could consume MINIJOY's key. | Fixed. The path must equal the canonical `/{owner}/{app}/requests/{id}[/status]` for the selected model, on the default port; otherwise the canonical URL is used. |
| F6 | Medium | DoS | The Worker parsed JSON with no size cap. | Fixed. `MAX_BODY_BYTES` (default 65536) is checked from `Content-Length` and the actual byte count before parsing/provider calls; oversized bodies get `413`. |
| F7 | Medium | Error hygiene | Provider error text was returned verbatim; the probe showed the fal key echoed back. | Fixed. Generate, status, and result failures return a generic provider message plus the upstream status; details are logged server-side only. |
| F8 | Low | Auth | Shared-secret comparison used `===` and there was no minimum length. | Constant-time comparison is in place. The 32-character minimum is enforced only when `MINIJOY_ENV`/`ENVIRONMENT`/`NODE_ENV` is `production`; set it explicitly. QA verifies production mode rejects a short secret. |
| F9 | Low | Headers | HTML/API responses lacked `nosniff`, `referrer-policy`, frame/CSP policy. | Fixed. `x-content-type-options: nosniff`, `referrer-policy: no-referrer`, `x-frame-options: DENY`, and `frame-ancestors 'none'` on the Node proxy; JSON security headers on the Worker. |
| F10 | Info | Static files | `/videos/*` is unauthenticated. The traversal guard works. | Unchanged by design; A narrowed the served root to `videos/` and the traversal regression test passes. |
| F11 | Info | Host header | `server.js` built URLs from `req.headers.host`. | Improved: `PUBLIC_ORIGIN` is supported and forwarded proto/host are used. If `PUBLIC_ORIGIN` is unset, the Host header still supplies the origin. |
| F12 | Low | Architecture | A's new top-level directories `FLIXO-BUSINESS`, `FLIXO-LOCALIZE`, `FLIXO-STUDIO`, and `flixo-group` were not in the ADR-0001 registry, so A's own module-boundary test failed. | Fixed. Registry entries and ADR rows added; architecture suite passes. |

## QA additions and fixes

- `worker.js`: accepts case-insensitive JWT `typ` and array `scope` claims;
  handles an unreadable request body; blocks common DNS-rebinding host suffixes
  in `imageUrl`.
- `server.js`: guards non-`Error` throws in the top-level catch.
- `FLIXO/film-pipeline.js`: rejects `null`/array input with `TypeError("input
  must be an object.")` instead of crashing on `.title`.
- `FLIXO100/command-center/worker.js`: constant-time owner-token comparison,
  byte-based body cap, JSON-object validation, generic JSON-parse errors.
- `FLIXO100/brain.js`: real newlines in prompts and output joins instead of
  literal `\n` text.
- `platform/architecture`: registered the four new top-level directories.
- Test files added: `test/security.worker.test.js`,
  `test/security.server.test.js`, `test/qa.audit.test.js`,
  `test/qa.server.test.js`, `test/flixo.test.js`,
  `test/command-center.test.js`; `test:security` and `test:qa` scripts added.

## Test evidence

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

`node --check` passes for every `.js` file. The full suite was run twice with
identical results.

## Remaining blockers

1. **`server.js` is not an authentication boundary (F1 residual).** The
   same-origin check stops ordinary cross-site browser abuse and rejects a
   conflicting cross-origin `Origin`, but a non-browser client can spoof
   `Sec-Fetch-Site`/`Origin` and still receive the injected service secret.
   Close it with short-lived user JWTs (and remove server-side injection) before
   exposing the Railway URL.
2. **Token issuance/login and job ownership are missing.** The Worker validates
   JWTs but nothing mints them. A `video:read` token can read any request ID it
   knows; binding jobs to `sub` needs durable storage (KV/D1).
3. **Rate limits are per-process.** In-memory buckets do not span Worker
   isolates or Railway instances. Use Durable Objects, KV, Cloudflare rate
   limiting, or a shared store. The Node limiter trusts forwarded IP headers, so
   the platform must overwrite them.
4. **`MINIJOY_ENV=production` is required** for the 32-character shared-secret
   check. Setting it is a deploy prerequisite; a stronger option is to enforce
   the minimum unconditionally.
5. **`imageUrl` DNS rebinding remains.** String validation cannot stop a public
   hostname resolving to a private address at provider fetch time. A CDN
   allowlist is the stronger control.
6. **Deployment/CI gap.** `.github/workflows/deploy.yml` can deploy `main`
   without waiting for `test.yml`; add a `needs: test` gate or trigger deploy
   from a successful test workflow.
7. **Production configuration.** Set `PUBLIC_ORIGIN`, `MINIJOY_ALLOWED_ORIGINS`,
   `MINIJOY_ENV=production`, and 32+ character `MINIJOY_API_SECRET` /
   `MINIJOY_USER_TOKEN_SECRET` / `FLIXO_OWNER_TOKEN`.
8. **Low-risk frontend/PWA items.** `index.html` assigns provider-supplied
   `videoUrl` to an anchor without an explicit `https:` scheme check;
   `PHONE-AI/sw.js` caches every GET, including cross-origin requests. Neither is
   exploited by current same-origin static content, but both should be tightened
   before adding third-party media or API calls.

## Reproduction

```bash
npm test
npm run test:security
npm run test:qa
```

The tests stub every provider call. They do not require or use production
secrets.

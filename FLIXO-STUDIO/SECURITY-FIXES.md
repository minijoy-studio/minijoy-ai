# FLIXO AI STUDIO — security review fixes

## Where the findings came from

There is no review artifact in the dedicated `minijoy-studio/flixo-ai-studio`
repository: it is empty (no commits, branches, issues, or advisories).

The published review in the monorepo is `FLIXO-STUDIO/REVIEW.md` on branch
`agent/flixo-ai-studio-b` (PR #17). That document states plainly that
`FLIXO-STUDIO/` did not exist when it ran, so it reviewed `FLIXO/` and
`FLIXO100/` instead. Its findings therefore target modules outside this
project's scope.

This change applies the same checklist and severity scheme to the actual
scaffold, adds regression tests for each applicable finding, and leaves the
cross-project findings for their owners.

## Findings addressed

| ID | Severity | Finding | Fix |
| --- | --- | --- | --- |
| S1 | High | No authentication on `/api/studio/*`; a local process or SSRF could create and read plans. | Optional `STUDIO_API_TOKEN` bearer auth with SHA-256 + `timingSafeEqual`. Binding to a non-loopback host without a token now fails closed. |
| S2 | Medium | No rate limiting; repeated requests could exhaust the in-memory plan store and CPU. | Per-client fixed-window limiter returns `429` with `Retry-After`; `/health` stays exempt. `X-Forwarded-For` is ignored unless `TRUST_PROXY=true`. |
| S3 | Medium | `POST` bodies were parsed regardless of `Content-Type`, so a cross-site form could trigger plan creation. | `application/json` is required; other types get `415`. |
| S4 | Low | Validation text could reflect long or control-character input; generic errors were mixed with typed errors. | `safeErrorMessage` strips control characters, collapses whitespace, and caps output at 300 characters. |
| S5 | Low | Missing browser isolation headers. | Added COOP, CORP, restrictive `Permissions-Policy`, `script-src-attr 'none'`, and `object-src 'none'`. |
| S6 | Low | No server timeouts or header caps (slow-client resource use). | `requestTimeout=15s`, `headersTimeout=10s`, `keepAliveTimeout=5s`, `maxHeadersCount=100`, `maxRequestsPerSocket=100`. |
| S7 | Low | Static path check used `resolve` only; an in-tree symlink could escape `public/`. | Both the public root and the requested file are `realpath`-resolved and containment is re-checked. |
| S8 | Low | Duplicate character names threw a plain `Error` and became a `500`. | Duplicate names are validated before the pipeline call and return `400`. |
| S9 | Info | Proxy headers could spoof the rate-limit identity if trusted blindly. | Trust is opt-in via `TRUST_PROXY=false` by default. |

Already correct and covered by tests:

- Body size is checked against `Content-Length` and enforced while streaming.
- Unexpected errors return a generic message; stack traces are never returned.
- No secrets or provider credentials are read, stored, or logged.
- JSON responses use `no-store`; the UI uses a strict CSP and `textContent`, not `innerHTML`.

## Not applicable

- Provider URL validation and provider-error redaction: no provider is called.
- Spend caps and budget guards: no paid provider is connected.
- Token comparison timing: there was no token; the new token path uses a constant-time comparison.

## Residual risks

- One shared token, not per-user accounts. There are no quotas beyond the rate limiter.
- Plans are in memory and single-process.
- The rate limiter is per process; a multi-instance deployment needs a shared limiter.
- HTTPS, a trusted authenticating proxy, and durable storage remain deployment work.
- Cross-project findings from `REVIEW.md` (`FLIXO/api.js` auth, `FLIXO100/` provider
  detail, SSRF validation, command-center rate limits) are not fixed here because
  they are outside `FLIXO-STUDIO/`.

## Verification

```bash
cd FLIXO-STUDIO && npm test   # 31 pass, 0 fail
cd .. && npm test             # 38 pass, 0 fail (includes the root worker suite)
```

Live checks also verified: public `/health`, `401` without a token, `200` with the
token, `415` for `text/plain`, and a non-loopback bind exiting with code 1 when
`STUDIO_API_TOKEN` is unset.

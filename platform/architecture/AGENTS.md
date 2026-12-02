# AGENTS.md — platform/architecture

Repository knowledge for agents working on architecture in `minijoy-studio/minijoy-ai`.

## Layout

- `adr/` — decision records (0001 boundaries, 0002 FLIXO CORE ↔ Command Center, 0003 provider-adapter contract).
- `contracts/provider-adapter.contract.js` — executable checker; dependency-free ESM.
- `test/` — architecture suite, auto-discovered by the root `npm test` (`node --test`).
- `requests/` — cross-project change requests. File one instead of editing a project.

## Commands

```bash
npm test                      # 46 tests: 20 MINIJOY API + 26 architecture
node --test platform/architecture/test/*.test.js   # architecture suite only
```

Node >= 20 (repo uses `node --test` and `Response.json`). No dependencies to install.

## Rules that are easy to get wrong

- Do not edit project directories (`FLIXO/`, `FLIXO100/`, `agents/`, `MINIJOY/`, `PHONE-AI/`, root `worker.js`/`server.js`). File an entry in `requests/` instead.
- The single cross-project import edge is `FLIXO100/command-center/worker.js → ../director.js`. CORE must never import Command Center.
- FLIXO CORE must stay plain ESM with no `node:` imports — `wrangler` bundles it into the Command Center Worker.
- Secrets live only in L2 adapters and are read from env; envelopes must never contain credential-like keys.
- `FLIXO100/brain.js` returns legacy statuses (`brain_not_configured`, `empty_model_response`) and omits `externalActionTaken` on failure branches. `normalizeProviderResult()` maps them; do not "fix" this by editing the project — see ARCH-REQ-001.
- The project registry (ADR-0001 + ADR-0004) must list every non-hidden top-level directory. Dot-directories (`.git`, `.github`, `.agent_tmp`, `.venv`) are ignored on purpose: before ADR-0004 an untracked dot-directory made `npm test` fail locally while CI stayed green.

## CI

`.github/workflows/test.yml` runs `npm test` on Node 20 and 24 for every branch
push and for pull requests. A same-repository branch push used to start two
identical runs (`push` + `pull_request`); the job now skips the duplicate
`pull_request` run for same-repository heads, and a `concurrency` group cancels
superseded runs. Fork pull requests still run through `pull_request`.
`.github/workflows/deploy.yml` now runs the test job first and `deploy` needs
it. Deployment itself is blocked on credentials: the last main runs failed with
`Authentication error [code: 10000]` from the Cloudflare API, so
`CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` are missing or expired.

## Known state (2026-12-02)

- The approval gate in `FLIXO100/director.js` is covered by
  `test/director-approval.test.js` (no project edit needed).
- `FLIXO100/brain.js` builds its prompt with `\\n` inside a template literal, so
  the model receives a literal backslash-n instead of a newline. Behaviour is
  unchanged by design (ADR-0003); fixing it needs a change inside `FLIXO100/`.
- `FLIXO/api.js` exports `handleFlixoRequest()` but nothing mounts it.
- `agents/manifest.json` and `agents/agent-config.json` use different agent vocabularies.
- `server.js` is untested: importing it starts an HTTP listener, so it needs a
  subprocess-based test rather than a direct import.

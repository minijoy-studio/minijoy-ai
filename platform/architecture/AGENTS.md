# AGENTS.md — platform/architecture

Repository knowledge for agents working on architecture in `minijoy-studio/minijoy-ai`.

## Layout

- `adr/` — decision records (0001 boundaries, 0002 FLIXO CORE ↔ Command Center, 0003 provider-adapter contract).
- `contracts/provider-adapter.contract.js` — executable checker; dependency-free ESM.
- `test/` — architecture suite, auto-discovered by the root `npm test` (`node --test`).
- `requests/` — cross-project change requests. File one instead of editing a project.

## Commands

```bash
npm test                      # 24 tests: 7 MINIJOY API + 17 architecture
node --test platform/architecture/test/   # architecture suite only
```

Node >= 20 (repo uses `node --test` and `Response.json`). No dependencies to install.

## Rules that are easy to get wrong

- Do not edit project directories (`FLIXO/`, `FLIXO100/`, `agents/`, `MINIJOY/`, `PHONE-AI/`, root `worker.js`/`server.js`). File an entry in `requests/` instead.
- The single cross-project import edge is `FLIXO100/command-center/worker.js → ../director.js`. CORE must never import Command Center.
- FLIXO CORE must stay plain ESM with no `node:` imports — `wrangler` bundles it into the Command Center Worker.
- Secrets live only in L2 adapters and are read from env; envelopes must never contain credential-like keys.
- `FLIXO100/brain.js` returns legacy statuses (`brain_not_configured`, `empty_model_response`) and omits `externalActionTaken` on failure branches. `normalizeProviderResult()` maps them; do not "fix" this by editing the project — see ARCH-REQ-001.

## Known state (2026-12-01)

- FLIXO 1000 AI CORE has no tests; the approval gate in `runApprovedAssignment()` is covered only by reading the code.
- `FLIXO/api.js` exports `handleFlixoRequest()` but nothing mounts it.
- `agents/manifest.json` and `agents/agent-config.json` use different agent vocabularies.

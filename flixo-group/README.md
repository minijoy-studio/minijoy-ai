# FLIXO GROUP — Central Management

Single source of truth for the 8-project launch: projects, the 16 agents
(2 per project: A = build, B = review/QA), deployment state, and blockers.

Everything here records **verified reality**. A conversation existing is not
an agent doing work; code existing is not a deployment.

## Files

| File | Purpose |
|---|---|
| `projects.json` | 8 projects with verified facts and blockers |
| `agents.json` | 16 agent blueprints and their first task |
| `deployments.json` | Append-only log of conversations created by `manage.py` |
| `STATUS.md` | Generated board (do not hand-edit) |
| `blockers.md` | Ordered list of what must be resolved first |
| `manage.py` | `check` / `status` / `deploy` tooling (stdlib only) |

## Usage

```bash
python3 flixo-group/manage.py check          # verify each repo exists (live GitHub API)
python3 flixo-group/manage.py status         # print board + rewrite STATUS.md
python3 flixo-group/manage.py deploy         # DRY RUN: show what would deploy
python3 flixo-group/manage.py deploy --execute --limit 2   # actually create conversations
```

`deploy` is a dry run unless `--execute` is given. It skips any project with no
repository, respects `--max-concurrent` (default 5), and appends a record to
`deployments.json` for every conversation it creates.

## Required environment

- `GITHUB_TOKEN` — for `check` (repository existence).
- `OPENHANDS_API_KEY` — for `deploy --execute` and live conversation counts.

Secrets are read from the environment only and never printed.

## Coordination contract (A vs B)

- Separate branches: `agent/<project>-a` and `agent/<project>-b`.
- Never push to `main`. Open a pull request.
- B reviews A's PRs; A resolves B's findings. Merge only with passing tests.
- Every completion claim needs real test output or a provider/URL confirmation.

## Status as of 2026-12-01

- Repositories: 1/8 (`minijoy-studio/minijoy-ai`)
- Launch-ready projects: 0/8
- Agents deployed and verified: 0/16
- Agents blocked (no repo): 14/16

See `blockers.md` for the ordered path forward.

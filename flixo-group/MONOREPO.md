# FLIXO GROUP — Monorepo Map

All 8 projects live in one repository: **`minijoy-studio/minijoy-ai`**.
No separate repositories are created or required. Existing code is used as-is;
each project owns one working directory and one pair of agent branches.

| # | Project | Working directory | Existing code reused |
|---|---|---|---|
| 1 | MINIJOY AI | `.` (root) + `MINIJOY/`, `PHONE-AI/` | `worker.js`, `server.js`, `index.html`, `agents/`, tests |
| 2 | FLIXO AI | `FLIXO/` | `api.js`, `film-pipeline.js`, `index.html` |
| 3 | FLIXO AI REPAIR | `FLIXO-MASTER/` | product spec (build on it) |
| 4 | FLIXO CORE AI | `FLIXO100/` | `router.js`, `brain.js`, `specialists.js`, `director.js`, registries |
| 5 | FLIXO COMMAND CENTER | `FLIXO100/command-center/` | `worker.js`, `index.html` (reads `../director.js`) |
| 6 | FLIXO AI STUDIO | `FLIXO-STUDIO/` | new (scaffold) |
| 7 | FLIXO BUSINESS AI | `FLIXO-BUSINESS/` | `MINIJOY/brain.md`, `FLIXO100/pilot-10-agents.json` |
| 8 | FLIXO AI LOCALIZE | `FLIXO-LOCALIZE/` | `FLIXO100/agents.json` (translation division) |

## Dependency notes
- FLIXO COMMAND CENTER imports `../director.js` from FLIXO CORE. It treats that file as read-only; a needed core change is a cross-project request to the FLIXO CORE agent.
- MINIJOY AI owns the repository root (shared config, CI, package.json). Other projects do not edit root files.

## Branching
Each project has two branches: `agent/<project>-a` (build) and `agent/<project>-b` (review/QA).
No agent pushes to `main`; all work goes through pull requests.

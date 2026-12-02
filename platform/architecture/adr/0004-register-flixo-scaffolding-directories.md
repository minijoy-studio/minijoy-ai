# ADR-0004 — Register the FLIXO scaffolding directories

- **Status:** Accepted
- **Date:** 2026-12-02
- **Owner:** MINIJOY AI Builder (A-role)
- **Amends:** ADR-0001 (project registry)
- **Scope:** `platform/architecture/` only. No project source is changed.

## Context

ADR-0001 requires every top-level project directory to have a registry entry,
and `module-boundaries.test.js` enforces it. After ADR-0001 was accepted, four
directories appeared at the repository root without registry entries:

| Directory | Content |
|---|---|
| `FLIXO-STUDIO/` | README scaffold for the studio UI + API |
| `FLIXO-BUSINESS/` | README scaffold for the business AI project |
| `FLIXO-LOCALIZE/` | README scaffold for the localization project |
| `flixo-group/` | FLIXO GROUP tracker: projects/agents/specialists/deployments JSON and `manage.py` |

Consequently `npm test` failed on every push to `main` with
`top-level directory "FLIXO-BUSINESS" has no ADR-0001 registry entry`, while the
same suite passed on branches cut before those directories landed. The check
also depended on the local working tree: it ignored `.git` and `.github` by
name but not other dot-directories, so an untracked `.agent_tmp/` or `.venv/`
made the suite fail locally and pass in CI.

## Decision

1. Register the four directories in the ADR-0001 registry as L0 scaffolding and
   management entries. They own no public surface and no runtime code.
2. Treat every dot-directory at the repository root as non-project. Only
   non-hidden, non-tool directories require a registry entry.
3. Keep the enforcement: adding a new non-hidden top-level directory without a
   registry entry still fails `npm test`.

## Consequences

**Positive**

- `main` is green again and the registry matches the real tree.
- The boundary check gives the same result locally and in CI.

**Negative / accepted trade-offs**

- The registry grows with each scaffold; a new product directory needs a small
  registry update in the same pull request.
- Hidden directories are trusted by convention. That is safe for `.git`,
  `.github`, and local tool caches, but a hidden directory that ships code would
  escape the check.

## Compliance check

```bash
npm test
```

`platform/architecture/test/module-boundaries.test.js` fails if a non-hidden
top-level directory has no registry entry, if a registered path disappears, or
if a forbidden import appears.

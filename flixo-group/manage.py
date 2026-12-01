#!/usr/bin/env python3
"""FLIXO GROUP management: check, status, deploy.

Stdlib only. No third-party dependencies.

Subcommands:
  check                 Verify each project repository exists (live GitHub API).
  status                Print the board and (re)write STATUS.md.
  deploy [--execute]    Plan (default) or execute agent conversation creation.

Safety:
  * deploy is a DRY RUN unless --execute is passed.
  * Projects without a repository are always skipped (an agent has nothing to work on).
  * Concurrent conversation cap (default 5) is respected.
  * No secrets are printed. GITHUB_TOKEN / OPENHANDS_API_KEY are read from env only.
"""
import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROJECTS = HERE / "projects.json"
AGENTS = HERE / "agents.json"
DEPLOYMENTS = HERE / "deployments.json"
STATUS_MD = HERE / "STATUS.md"

GH_API = "https://api.github.com"
OH_API = "https://app.all-hands.dev"


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def load(path, default=None):
    if not path.exists():
        return default
    return json.loads(path.read_text())


def save(path, data):
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def http_json(url, token, method="GET", body=None, timeout=25):
    headers = {"Accept": "application/json", "User-Agent": "flixo-group-manage"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, headers=headers, method=method, data=data)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            parsed = json.loads(raw) if raw else None
        except ValueError:
            parsed = raw.decode(errors="replace")[:300]
        return e.code, parsed


def github_token():
    return os.environ.get("GITHUB_TOKEN") or os.environ.get("OH_GIT_CREDENTIAL_ACCESS_TOKEN_GITHUB")


def oh_token():
    return os.environ.get("OPENHANDS_API_KEY") or os.environ.get("OPENHANDS_CLOUD_API_KEY")


# --------------------------------------------------------------------------
# check
# --------------------------------------------------------------------------
def check():
    projects = load(PROJECTS)
    token = github_token()
    if not token:
        print("GITHUB_TOKEN not set; cannot verify repository existence.", file=sys.stderr)
        return 2
    changed = False
    print(f"{'PROJECT':<22} {'REPO':<38} RESULT")
    for p in projects["projects"]:
        repo = p.get("repo")
        if not repo:
            print(f"{p['id']:<22} {'(none declared)':<38} NO_REPO")
            continue
        status, _ = http_json(f"{GH_API}/repos/{repo}", token)
        exists = status == 200
        if exists != p.get("repo_exists"):
            p["repo_exists"] = exists
            changed = True
        print(f"{p['id']:<22} {repo:<38} {'EXISTS' if exists else 'MISSING (' + str(status) + ')'}")
    projects["last_checked"] = now_iso()
    save(PROJECTS, projects)
    print(f"\nChecked {len(projects['projects'])} projects. {'Saved changes.' if changed else 'No change.'}")
    return 0


# --------------------------------------------------------------------------
# status
# --------------------------------------------------------------------------
def _running_conversations():
    token = oh_token()
    if not token:
        return None
    status, data = http_json(f"{OH_API}/api/v1/app-conversations/search?limit=50", token)
    if status != 200 or not data:
        return None
    items = data if isinstance(data, list) else data.get("items", [])
    return sum(1 for i in items if i.get("execution_status") == "running")


def status():
    projects = load(PROJECTS)
    agents = load(AGENTS)
    deployments = load(DEPLOYMENTS, {"deployments": []})

    proj_list = projects["projects"]
    agent_list = agents["agents"]

    repos_present = [p for p in proj_list if p.get("repo_exists")]
    launch_ready = [p for p in proj_list if p.get("launch_ready")]
    deployed_agents = [a for a in agent_list if a.get("status") == "deployed"]
    blocked_agents = [a for a in agent_list if str(a.get("status", "")).startswith("blocked")]
    running = _running_conversations()

    lines = []
    lines.append("# FLIXO GROUP — Master Status")
    lines.append("")
    lines.append(f"Updated: {now_iso()}")
    lines.append("")
    lines.append("This board records verified reality only. A conversation existing is not")
    lines.append("the same as an agent producing verified work, and code existing is not the")
    lines.append("same as a project being deployed.")
    lines.append("")
    lines.append("## Headline")
    lines.append("")
    lines.append(f"- Projects with a repository: **{len(repos_present)}/{len(proj_list)}**")
    lines.append(f"- Projects launch-ready: **{len(launch_ready)}/{len(proj_list)}**")
    lines.append(f"- Agents deployed (and verified): **{len(deployed_agents)}/{len(agent_list)}**")
    lines.append(f"- Agents blocked (no repo/precondition): **{len(blocked_agents)}/{len(agent_list)}**")
    lines.append(f"- OpenHands conversations currently running: **{running if running is not None else 'unknown'}**")
    lines.append("")
    lines.append("## Projects")
    lines.append("")
    lines.append("| Project | Repo | Backend verified | Deployed | Auth | Payments | Launch-ready |")
    lines.append("|---|---|---|---|---|---|---|")
    for p in proj_list:
        v = p.get("verified", {})

        def b(*keys):
            for k in keys:
                if k in v:
                    val = v[k]
                    if val is None:
                        return "unverified"
                    return "yes" if val is True else ("no" if val is False else str(val))
            return "n/a"

        repo = p.get("repo") or "—"
        lines.append(
            f"| {p['name']} | {repo} | {b('backend_worker', 'backend')} "
            f"| {b('deployed_cloudflare', 'deployed')} "
            f"| {b('user_authentication', 'auth')} "
            f"| {b('payments')} | {'YES' if p.get('launch_ready') else 'NO'} |"
        )
    lines.append("")
    lines.append("## Agents")
    lines.append("")
    lines.append("| Agent | Project | Role | Repo | Status |")
    lines.append("|---|---|---|---|---|")
    for a in agent_list:
        lines.append(f"| {a['id']} | {a['project']} | {a['role']} | {a.get('repo') or '—'} | {a['status']} |")
    lines.append("")
    lines.append("## Deployment log")
    lines.append("")
    if deployments.get("deployments"):
        lines.append("| Time | Agent | Project | Conversation | State |")
        lines.append("|---|---|---|---|---|")
        for d in deployments["deployments"][-40:]:
            lines.append(f"| {d.get('time')} | {d.get('agent')} | {d.get('project')} | {d.get('conversation_id') or '—'} | {d.get('state')} |")
    else:
        lines.append("No agents have been deployed by this management system.")
    lines.append("")

    md = "\n".join(lines)
    STATUS_MD.write_text(md)
    print(md)
    print(f"\n(also written to {STATUS_MD})")
    return 0


# --------------------------------------------------------------------------
# deploy
# --------------------------------------------------------------------------
def build_prompt(project, agent):
    artifacts = agent.get("artifacts") or []
    art = ("\nExisting code in your scope: " + ", ".join(artifacts)) if artifacts else ""
    return (
        f"You are {agent['id']}, the {agent['role']} agent for FLIXO GROUP project "
        f"'{project['name']}'.\n\n"
        f"This is a MONOREPO: {agent['repo']}. All 8 projects share this one repository.\n"
        f"Your scope directory is: {agent['workdir']} (work only inside it).{art}\n\n"
        f"Role A = architecture, coding, features, APIs, integrations, implementation.\n"
        f"Role B = parallel development, code review, testing, debugging, security, QA.\n\n"
        f"Hard rules:\n"
        f"- Create and work on branch {agent.get('branch') or 'main'}. Never push to main; open a pull request.\n"
        f"- Edit only files inside your scope directory ({agent['workdir']}). If you need a change "
        f"in another project's files, report it as a cross-project request instead of editing it.\n"
        f"- Inspect existing code before changing it. Preserve working code.\n"
        f"- Run tests and paste real output. Never report unrun tests as passing.\n"
        f"- Never expose secrets. Do not deploy to production without explicit human approval.\n"
        f"- Do not request payment or deployment credentials; use injectable/mock providers in tests.\n"
        f"- If a prerequisite is missing, report it as a blocker instead of pretending success.\n\n"
        f"First task: {agent['first_task']}\n\n"
        f"When done, post a short PR-style summary: what changed, test evidence, and remaining blockers."
    )


def deploy(execute, only_project=None, limit=None, max_concurrent=5):
    projects = load(PROJECTS)
    agents = load(AGENTS)
    deployments = load(DEPLOYMENTS, {"deployments": []})
    proj_by_id = {p["id"]: p for p in projects["projects"]}

    token = oh_token()
    if execute and not token:
        print("OPENHANDS_API_KEY not set; cannot execute. Use dry-run or set the key.", file=sys.stderr)
        return 2

    if execute:
        running = _running_conversations()
        if running is None:
            print("Could not determine running conversations; refusing to execute.", file=sys.stderr)
            return 2
        if running >= max_concurrent:
            print(f"{running} conversations already running (cap {max_concurrent}). Wait or raise cap.", file=sys.stderr)
            return 2

    candidates = []
    skipped = []
    for a in agents["agents"]:
        if only_project and a["project"] != only_project:
            continue
        proj = proj_by_id.get(a["project"])
        if not proj or not proj.get("repo_exists") or not a.get("repo"):
            skipped.append((a["id"], "no repository exists for this project"))
            continue
        if a.get("status") == "deployed":
            skipped.append((a["id"], "already deployed"))
            continue
        candidates.append((proj, a))

    if limit:
        candidates = candidates[:limit]

    print(f"{'AGENT':<22} {'PROJECT':<20} {'REPO':<34} ACTION")
    for proj, a in candidates:
        print(f"{a['id']:<22} {a['project']:<20} {a['repo']:<34} {'DEPLOY' if execute else 'would deploy (dry-run)'}")
    for aid, reason in skipped:
        print(f"{aid:<22} {'':<20} {'':<34} SKIP: {reason}")

    if not execute:
        print(f"\nDry run: {len(candidates)} would deploy, {len(skipped)} skipped. "
              f"Re-run with --execute to create conversations.")
        return 0

    # Re-check running count before each creation to respect the cap.
    created = 0
    for proj, a in candidates:
        running = _running_conversations() or 0
        if running >= max_concurrent:
            print(f"Reached concurrency cap ({max_concurrent}); stopping. Created {created}.")
            break
        body = {
            "initial_message": {"content": [{"type": "text", "text": build_prompt(proj, a)}]},
            "selected_repository": a["repo"],
            "selected_branch": "main",
            "title": f"{a['id']} — {proj['name']} ({'build' if a['role'] == 'A' else 'review/QA'})",
        }
        code, resp = http_json(f"{OH_API}/api/v1/app-conversations", token, "POST", body, timeout=60)
        conv_id = None
        start_id = None
        if isinstance(resp, dict):
            conv_id = resp.get("app_conversation_id") or resp.get("id")
            start_id = resp.get("id")
        record = {
            "time": now_iso(), "agent": a["id"], "project": a["project"],
            "conversation_id": conv_id, "start_task_id": start_id,
            "http_status": code, "state": "created" if code in (200, 201) else f"error_{code}",
        }
        deployments["deployments"].append(record)
        save(DEPLOYMENTS, deployments)
        if code in (200, 201):
            a["status"] = "deploy_requested"
            created += 1
            print(f"created {a['id']} -> {conv_id}")
        else:
            print(f"FAILED {a['id']} (HTTP {code}): {str(resp)[:200]}")
    save(AGENTS, agents)
    print(f"\nExecuted. {created} conversation(s) requested.")
    return 0


def main():
    ap = argparse.ArgumentParser(description="FLIXO GROUP management")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("check", help="verify project repositories exist")
    sub.add_parser("status", help="render STATUS.md and print board")
    d = sub.add_parser("deploy", help="plan or execute agent deployment")
    d.add_argument("--execute", action="store_true", help="actually create conversations")
    d.add_argument("--project", help="limit to one project id")
    d.add_argument("--limit", type=int, help="max agents to deploy this run")
    d.add_argument("--max-concurrent", type=int, default=5, help="concurrent conversation cap")
    args = ap.parse_args()

    if args.cmd == "check":
        return check()
    if args.cmd == "status":
        return status()
    if args.cmd == "deploy":
        return deploy(args.execute, args.project, args.limit, args.max_concurrent)
    return 1


if __name__ == "__main__":
    sys.exit(main())

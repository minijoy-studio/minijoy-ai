import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "./worker.js";

const PORT = Number(process.env.PORT || 3000);
const HOST = "0.0.0.0";
const ROOT = fileURLToPath(new URL(".", import.meta.url));
const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".webp": "image/webp", ".mp4": "video/mp4"
};

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error("Request body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function send(res, status, body, contentType = "application/json; charset=utf-8") {
  res.statusCode = status;
  res.setHeader("content-type", contentType);
  res.setHeader("cache-control", "no-store");
  res.end(body);
}

async function readJsonFile(rel, fallback) {
  try {
    return JSON.parse(await readFile(resolve(ROOT, rel), "utf8"));
  } catch {
    return fallback;
  }
}

// Aggregates the FLIXO GROUP tracker into one dashboard payload. Every value
// is read from recorded state; empty datasets stay empty instead of invented.
async function groupStatus() {
  const [projectsDoc, agentsDoc, specDoc, depDoc] = await Promise.all([
    readJsonFile("flixo-group/projects.json", { projects: [] }),
    readJsonFile("flixo-group/agents.json", { agents: [] }),
    readJsonFile("flixo-group/specialists.json", { agents: [] }),
    readJsonFile("flixo-group/deployments.json", { deployments: [] }),
  ]);
  const depBy = {};
  for (const d of depDoc.deployments || []) depBy[d.agent] = d;

  const agents = [];
  for (const a of agentsDoc.agents || []) {
    const d = depBy[a.id] || {};
    agents.push({
      id: a.id, project: a.project, kind: "project", role: a.role,
      status: d.state || a.status || "not_deployed",
      conversation_id: d.conversation_id || null, ui: d.ui || null,
    });
  }
  for (const a of specDoc.agents || []) {
    const d = depBy[a.id] || {};
    agents.push({
      id: a.id, project: "shared", kind: "specialist", name: a.name,
      status: d.state || a.status || "not_deployed",
      conversation_id: d.conversation_id || null, ui: d.ui || null,
    });
  }

  const counts = {};
  for (const r of agents) counts[r.status] = (counts[r.status] || 0) + 1;

  const projects = (projectsDoc.projects || []).map((p) => {
    const v = p.verified || {};
    const bools = Object.values(v).filter((x) => typeof x === "boolean");
    return {
      id: p.id, name: p.name, repo: p.repo || null, workdir: p.workdir || null,
      launch_ready: Boolean(p.launch_ready),
      blocker_count: (p.blockers || []).length,
      checks_passed: bools.filter(Boolean).length,
      checks_total: bools.length,
    };
  });

  return {
    generated_at: new Date().toISOString(),
    summary: {
      projects_total: projects.length,
      projects_launch_ready: projects.filter((p) => p.launch_ready).length,
      agents_total: agents.length,
      agents_by_state: counts,
    },
    projects,
    agents,
    clients: [],
    orders: [],
    finances: { currency: "USD", revenue: 0, expenses: 0, profit: 0 },
    reports: [],
    data_notes: {
      clients: "No client records exist yet.",
      orders: "No order records exist yet.",
      finances: "No payment provider is connected; all figures are zero by fact, not estimate.",
      reports: "No generated reports yet.",
    },
  };
}

const server = createServer(async (req, res) => {
  try {
    const host = req.headers.host || "localhost";
    const url = new URL(req.url || "/", `http://${host}`);

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/dashboard" || url.pathname === "/dashboard/")) {
      const html = await readFile(resolve(ROOT, "FLIXO100/command-center/index.html"));
      return send(res, 200, html, "text/html; charset=utf-8");
    }

    if (req.method === "GET" && url.pathname === "/minijoy") {
      const html = await readFile(resolve(ROOT, "index.html"));
      return send(res, 200, html, "text/html; charset=utf-8");
    }

    if (req.method === "GET" && url.pathname === "/api/group/status") {
      return send(res, 200, JSON.stringify(await groupStatus()));
    }

    if (req.method === "GET" && url.pathname.startsWith("/videos/")) {
      const requested = resolve(ROOT, decodeURIComponent(url.pathname.slice(1)));
      if (!requested.startsWith(ROOT + sep)) {
        return send(res, 403, JSON.stringify({ ok: false, error: "Forbidden" }));
      }
      try {
        const file = await readFile(requested);
        const ext = requested.slice(requested.lastIndexOf(".")).toLowerCase();
        return send(res, 200, file, MIME[ext] || "application/octet-stream");
      } catch {
        return send(res, 404, JSON.stringify({ ok: false, error: "Media not found" }));
      }
    }

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (Array.isArray(value)) headers.set(key, value.join(", "));
      else if (value !== undefined) headers.set(key, value);
    }

    // Fail closed: this public Node server has no end-user authentication yet.
    // Never inject MINIJOY_API_SECRET for anonymous browser requests. Re-enable
    // these routes only after verified user auth, quotas, and abuse controls exist.
    if (url.pathname.startsWith("/api/") && url.pathname !== "/api/group/status") {
      return send(res, 503, JSON.stringify({
        ok: false,
        error: "Video API is temporarily disabled until secure user authentication and usage limits are implemented."
      }));
    }

    const init = { method: req.method, headers };
    if (req.method !== "GET" && req.method !== "HEAD") {
      init.body = await readBody(req);
    }

    const request = new Request(url, init);
    const response = await worker.fetch(request, process.env);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    const status = error.message === "Request body too large" ? 413 : 500;
    send(res, status, JSON.stringify({
      ok: false,
      error: status === 413 ? "Request body too large" : "Internal server error"
    }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`MINIJOY AI listening on ${HOST}:${PORT}`);
});

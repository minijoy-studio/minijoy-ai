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

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
};

// Only these client headers reach the Worker. Host, connection and
// content-length are rebuilt by the Node runtime.
const FORWARDED_HEADERS = new Set([
  "accept", "accept-language", "authorization", "content-type", "origin",
  "user-agent", "x-request-id", "x-minijoy-secret",
]);

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function bodyLimit() {
  return positiveInt(process.env.MAX_BODY_BYTES, 65536);
}

function allowedOrigins() {
  const configured = [process.env.MINIJOY_ALLOWED_ORIGINS, process.env.ALLOWED_ORIGINS, process.env.CORS_ALLOWED_ORIGINS]
    .filter(value => typeof value === "string")
    .join(",");
  return new Set(configured.split(",").map(value => value.trim()).filter(Boolean));
}

function ownOrigin(req) {
  if (process.env.PUBLIC_ORIGIN) {
    try {
      return new URL(process.env.PUBLIC_ORIGIN).origin;
    } catch {
      // Fall through to the request host.
    }
  }
  const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
  return `${proto === "https" ? "https" : "http"}://${req.headers.host || "localhost"}`;
}

function corsFor(req) {
  const origin = req.headers.origin;
  if (!origin) return {};
  if (origin !== ownOrigin(req) && !allowedOrigins().has(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "vary": "Origin",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, x-minijoy-secret, authorization",
    "access-control-max-age": "600",
  };
}

const rateBuckets = new Map();

function clientIp(req) {
  const connectingIp = req.headers["cf-connecting-ip"];
  if (connectingIp) return String(connectingIp).split(",")[0].trim();
  const forwarded = req.headers["x-forwarded-for"];
  if (forwarded) return String(forwarded).split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
}

function rateLimit(req) {
  const max = positiveInt(process.env.RATE_LIMIT_MAX, 30);
  const windowMs = positiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60000);
  const key = clientIp(req);
  const now = Date.now();
  if (rateBuckets.size >= 1000) {
    for (const [bucketKey, bucket] of rateBuckets) {
      if (bucket.resetAt <= now) rateBuckets.delete(bucketKey);
    }
  }
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }
  bucket.count += 1;
  if (bucket.count <= max) return null;
  return Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
}

// Same-origin browser calls may use the server-side secret. A caller-supplied
// credential is always forwarded unchanged; it is never replaced.
function browserContext(req) {
  if (req.headers["sec-fetch-site"] !== "same-origin") return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  return origin === ownOrigin(req) || allowedOrigins().has(origin);
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("Request body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function send(res, status, body, contentType = "application/json; charset=utf-8", extra = {}) {
  res.statusCode = status;
  res.setHeader("content-type", contentType);
  res.setHeader("cache-control", "no-store");
  for (const [key, value] of Object.entries({ ...SECURITY_HEADERS, ...extra })) {
    res.setHeader(key, value);
  }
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
    const url = new URL(req.url || "/", ownOrigin(req));
    const isApi = url.pathname.startsWith("/api/");
    const cors = corsFor(req);

    if (isApi && req.method === "OPTIONS") {
      return send(res, 204, "", undefined, cors);
    }

    if (isApi) {
      const retryAfter = rateLimit(req);
      if (retryAfter) {
        return send(res, 429, JSON.stringify({ ok: false, error: "Too many requests" }), undefined, {
          ...cors,
          "retry-after": String(retryAfter),
        });
      }
      const declared = Number.parseInt(req.headers["content-length"] || "", 10);
      if (Number.isFinite(declared) && declared > bodyLimit()) {
        return send(res, 413, JSON.stringify({ ok: false, error: "Request body too large" }), undefined, cors);
      }
    }

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/dashboard" || url.pathname === "/dashboard/")) {
      const html = await readFile(resolve(ROOT, "FLIXO100/command-center/index.html"));
      return send(res, 200, html, "text/html; charset=utf-8", cors);
    }

    if (req.method === "GET" && url.pathname === "/minijoy") {
      const html = await readFile(resolve(ROOT, "index.html"));
      return send(res, 200, html, "text/html; charset=utf-8", cors);
    }

    if (req.method === "GET" && url.pathname === "/api/group/status") {
      return send(res, 200, JSON.stringify(await groupStatus()), undefined, cors);
    }

    if (req.method === "GET" && url.pathname.startsWith("/videos/")) {
      const videosRoot = resolve(ROOT, "videos");
      const requested = resolve(videosRoot, decodeURIComponent(url.pathname.slice("/videos/".length)));
      if (requested !== videosRoot && !requested.startsWith(videosRoot + sep)) {
        return send(res, 403, JSON.stringify({ ok: false, error: "Forbidden" }), undefined, cors);
      }
      try {
        const file = await readFile(requested);
        const ext = requested.slice(requested.lastIndexOf(".")).toLowerCase();
        return send(res, 200, file, MIME[ext] || "application/octet-stream", cors);
      } catch {
        return send(res, 404, JSON.stringify({ ok: false, error: "Media not found" }), undefined, cors);
      }
    }

    // A caller-supplied secret or JWT is forwarded unchanged. The server-side
    // secret is injected only for a same-origin browser context, so anonymous
    // callers can no longer use the Railway URL as an open fal.ai proxy.
    let injectSecret = false;
    if (isApi) {
      const hasClientCredential = Boolean(req.headers["x-minijoy-secret"] || req.headers.authorization);
      if (hasClientCredential) {
        injectSecret = false;
      } else if (browserContext(req)) {
        if (!process.env.MINIJOY_API_SECRET) {
          return send(res, 503, JSON.stringify({ ok: false, error: "API is not configured" }), undefined, cors);
        }
        injectSecret = true;
      } else {
        return send(res, 401, JSON.stringify({ ok: false, error: "Unauthorized" }), undefined, cors);
      }
    }

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (!FORWARDED_HEADERS.has(key)) continue;
      if (Array.isArray(value)) headers.set(key, value.join(", "));
      else if (value !== undefined) headers.set(key, value);
    }
    if (injectSecret) headers.set("x-minijoy-secret", process.env.MINIJOY_API_SECRET);
    headers.set("cf-connecting-ip", clientIp(req));

    const init = { method: req.method, headers };
    if (req.method !== "GET" && req.method !== "HEAD") {
      init.body = await readBody(req, bodyLimit());
    }

    const request = new Request(url, init);
    const response = await worker.fetch(request, process.env);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
      if (!res.hasHeader(key)) res.setHeader(key, value);
    }
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    const status = error?.message === "Request body too large" ? 413 : 500;
    send(res, status, JSON.stringify({
      ok: false,
      error: status === 413 ? "Request body too large" : "Internal server error"
    }), undefined, corsFor(req));
  }
});

if (process.env.NODE_ENV === "production") {
  const secret = process.env.MINIJOY_API_SECRET;
  if (!secret || secret.length < 32) {
    console.error("MINIJOY_API_SECRET must be set to at least 32 characters in production.");
    process.exit(1);
  }
}

server.listen(PORT, HOST, () => {
  console.log(`MINIJOY AI listening on ${HOST}:${PORT}`);
});

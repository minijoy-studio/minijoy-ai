import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { config as defaultConfig } from "./config.js";
import { STUDIO } from "./capabilities.js";
import { HttpError, readJson, sendJson, sendMethodNotAllowed } from "./http.js";
import { createPlanStore } from "./plans/store.js";
import { createStudioPlan, buildStudioScenePrompt } from "./plans/service.js";

const PUBLIC_DIR = resolve(fileURLToPath(new URL("../public/", import.meta.url)));
const PLAN_ID = "([A-Za-z0-9_-]{1,80})";
const PLAN_ROUTE = new RegExp(`^/api/studio/plans/${PLAN_ID}$`);
const PROMPT_ROUTE = new RegExp(`^/api/studio/plans/${PLAN_ID}/scenes/([1-9]\\d{0,4})/prompt$`);
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8"
};
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
  "connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

function recordView(record) {
  return {
    planId: record.id,
    createdAt: new Date(record.createdAt).toISOString(),
    plan: record.plan
  };
}

function validationFailure(response, error) {
  if (error instanceof TypeError || error instanceof RangeError) {
    return sendJson(response, 400, { ok: false, error: error.message });
  }
  throw error;
}

function handleHealth(request, response) {
  if (request.method !== "GET") return sendMethodNotAllowed(response, ["GET"]);
  return sendJson(response, 200, {
    ok: true,
    service: STUDIO.service,
    version: STUDIO.version,
    status: "healthy",
    mode: STUDIO.mode,
    pipeline: STUDIO.pipeline,
    providers: STUDIO.providers,
    time: new Date().toISOString()
  });
}

function handleCapabilities(request, response) {
  if (request.method !== "GET") return sendMethodNotAllowed(response, ["GET"]);
  return sendJson(response, 200, {
    ok: true,
    service: STUDIO.service,
    version: STUDIO.version,
    mode: STUDIO.mode,
    pipeline: STUDIO.pipeline,
    durations: STUDIO.durations,
    sceneSeconds: STUDIO.sceneSeconds,
    suggestedGenres: STUDIO.suggestedGenres,
    providers: STUDIO.providers,
    limitations: STUDIO.limitations
  });
}

async function handleCreatePlan(request, response, store, config) {
  if (request.method !== "POST") return sendMethodNotAllowed(response, ["POST"]);
  const input = await readJson(request, config.maxBodyBytes);

  let plan;
  try {
    plan = createStudioPlan(input);
  } catch (error) {
    return validationFailure(response, error);
  }

  const record = store.save(plan);
  return sendJson(response, 201, { ok: true, ...recordView(record) });
}

function handleGetPlan(request, response, store, planId) {
  if (request.method !== "GET") return sendMethodNotAllowed(response, ["GET"]);
  const record = store.get(planId);
  if (!record) return sendJson(response, 404, { ok: false, error: "Plan not found." });
  return sendJson(response, 200, { ok: true, ...recordView(record) });
}

async function handleScenePrompt(request, response, store, config, planId, sceneNumber) {
  if (request.method !== "POST") return sendMethodNotAllowed(response, ["POST"]);
  const record = store.get(planId);
  if (!record) return sendJson(response, 404, { ok: false, error: "Plan not found." });

  const overrides = await readJson(request, config.maxBodyBytes);
  let prompt;
  try {
    prompt = buildStudioScenePrompt(record.plan, sceneNumber, overrides);
  } catch (error) {
    return validationFailure(response, error);
  }

  if (!prompt) {
    return sendJson(response, 404, {
      ok: false,
      error: `Scene ${sceneNumber} does not exist in this plan.`
    });
  }
  return sendJson(response, 200, { ok: true, planId, sceneNumber, prompt });
}

async function serveStatic(request, response, pathname) {
  let relative;
  try {
    const decoded = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
    relative = decoded.replace(/^\/+/, "");
  } catch {
    return sendJson(response, 400, { ok: false, error: "Malformed URL." });
  }

  if (!relative || relative.includes("\0")) {
    return sendJson(response, 404, { ok: false, error: "Not found." });
  }

  const filePath = resolve(PUBLIC_DIR, relative);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + sep)) {
    return sendJson(response, 404, { ok: false, error: "Not found." });
  }

  try {
    const body = await readFile(filePath);
    response.writeHead(200, {
      "content-type": MIME[extname(filePath).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "content-security-policy": CSP
    });
    response.end(request.method === "HEAD" ? undefined : body);
  } catch {
    sendJson(response, 404, { ok: false, error: "Not found." });
  }
}

export function createRequestHandler({ store, config = defaultConfig }) {
  return async function handler(request, response) {
    try {
      const url = new URL(request.url || "/", "http://localhost");

      if (url.pathname === "/health") return handleHealth(request, response);
      if (url.pathname === "/api/studio/capabilities") {
        return handleCapabilities(request, response);
      }
      if (url.pathname === "/api/studio/plans") {
        return await handleCreatePlan(request, response, store, config);
      }

      const promptMatch = url.pathname.match(PROMPT_ROUTE);
      if (promptMatch) {
        return await handleScenePrompt(
          request, response, store, config, promptMatch[1], Number(promptMatch[2])
        );
      }

      const planMatch = url.pathname.match(PLAN_ROUTE);
      if (planMatch) {
        return handleGetPlan(request, response, store, planMatch[1]);
      }

      if (url.pathname.startsWith("/api/")) {
        return sendJson(response, 404, { ok: false, error: "Route not found." });
      }

      if (request.method === "GET" || request.method === "HEAD") {
        return await serveStatic(request, response, url.pathname);
      }
      return sendMethodNotAllowed(response, ["GET", "HEAD"]);
    } catch (error) {
      if (error instanceof HttpError) {
        return sendJson(response, error.status, { ok: false, error: error.message }, error.headers);
      }
      console.error("[flixo-studio] unhandled request error:", error?.message);
      return sendJson(response, 500, { ok: false, error: "Internal server error." });
    }
  };
}

export function createStudioServer({ store = createPlanStore(), config = defaultConfig } = {}) {
  return createServer(createRequestHandler({ store, config }));
}

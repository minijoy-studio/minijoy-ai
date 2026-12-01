/**
 * FLIXO 1000 AI — Cloudflare Worker API.
 *
 * Required Worker secrets/variables:
 *   FLIXO_OWNER_TOKEN (secret, long random token, at least 32 characters)
 *   FLIXO_AI_API_URL   (variable, e.g. https://api.openai.com/v1/responses)
 *   FLIXO_AI_API_KEY   (secret)
 *   FLIXO_AI_MODEL     (variable supported by provider)
 * Optional:
 *   FLIXO_ALLOWED_ORIGINS (comma-separated exact origins; same-origin requests always allowed)
 *
 * Security boundaries enforced here:
 *   - Owner token compared in constant time; a missing or short token fails closed.
 *   - CORS answers only exact configured origins (no wildcards, no suffix matching).
 *   - /api/health returns configuration flags only, never values.
 *   - Provider results and exceptions are filtered so upstream error text (which can
 *     echo key fragments) never reaches the caller.
 *
 * Never place secrets in browser code or Git.
 */
import { planOwnerCommand, runApprovedAssignment } from "../director.js";
import {
  MAX_BODY_BYTES,
  MIN_TOKEN_LENGTH,
  parseAllowedOrigins,
  redact,
  timingSafeEqual
} from "./security.js";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer"
};
const CORS_HEADERS = {
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "600"
};
const PUBLIC_PATHS = new Set(["/api/health"]);
const OWNER_PATHS = new Set(["/api/command", "/api/execute"]);
const RESULT_FIELDS = [
  "ok",
  "status",
  "plan",
  "planText",
  "externalActionTaken",
  "requiresHumanApproval",
  "httpStatus"
];
const SAFE_ERROR_MESSAGES = {
  provider_error: "The AI provider rejected the request. Check provider credentials and configuration.",
  empty_model_response: "The AI provider returned an empty response.",
  brain_not_configured: "AI provider configuration is missing.",
  approval_required: "Owner approval is required before execution.",
  unknown_or_unavailable_specialist: "That specialist is not available.",
  request_error: "The request could not be processed."
};

class RequestError extends Error {}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return {};
  const sameOrigin = origin === new URL(request.url).origin;
  if (!sameOrigin && !parseAllowedOrigins(env).has(origin)) return null;
  return { "Access-Control-Allow-Origin": origin, "Vary": "Origin", ...CORS_HEADERS };
}

function ownerToken(env) {
  const token = env?.FLIXO_OWNER_TOKEN;
  return typeof token === "string" && token.length >= MIN_TOKEN_LENGTH ? token : null;
}

function authorized(request, env) {
  const expected = ownerToken(env);
  if (!expected) return false;
  const header = request.headers.get("Authorization") || "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : header;
  return timingSafeEqual(supplied, expected);
}

async function readBody(request) {
  if (Number(request.headers.get("Content-Length") || 0) > MAX_BODY_BYTES) {
    throw new RequestError("Request body is too large.");
  }
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) throw new RequestError("Request body is too large.");
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new RequestError("Request body must be valid JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new RequestError("Request body must be a JSON object.");
  }
  return body;
}

// Provider output is relayed to the owner, so only known fields may leave the Worker.
// brain.js attaches the upstream response body as `detail`, which can echo key fragments.
function publicResult(result) {
  if (!result || typeof result !== "object") {
    return { ok: false, status: "request_error", error: SAFE_ERROR_MESSAGES.request_error };
  }
  const out = {};
  for (const key of RESULT_FIELDS) {
    if (result[key] !== undefined) out[key] = result[key];
  }
  if (out.ok !== true) out.error = SAFE_ERROR_MESSAGES[out.status] || SAFE_ERROR_MESSAGES.request_error;
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const known = PUBLIC_PATHS.has(url.pathname) || OWNER_PATHS.has(url.pathname);

    const cors = corsHeaders(request, env);
    if (cors === null) return json({ ok: false, error: "Origin not allowed." }, 403, { Vary: "Origin" });

    if (request.method === "OPTIONS") {
      if (!known) return json({ ok: false, error: "Not found." }, 404, cors);
      return new Response(null, { status: 204, headers: { ...JSON_HEADERS, ...cors } });
    }

    const respond = (data, status = 200) => json(data, status, cors);

    if (request.method === "GET" && url.pathname === "/api/health") {
      return respond({
        ok: true,
        service: "FLIXO Command Center API",
        aiConfigured: Boolean(env?.FLIXO_AI_API_URL && env?.FLIXO_AI_API_KEY && env?.FLIXO_AI_MODEL),
        ownerAuthConfigured: Boolean(ownerToken(env))
      });
    }

    if (request.method !== "POST" || !OWNER_PATHS.has(url.pathname)) {
      return respond({ ok: false, error: "Not found." }, 404);
    }
    if (!authorized(request, env)) return respond({ ok: false, error: "Owner authorization required." }, 401);
    if (!env?.FLIXO_AI_API_URL || !env?.FLIXO_AI_API_KEY || !env?.FLIXO_AI_MODEL) {
      return respond({
        ok: false,
        status: "brain_not_configured",
        error: SAFE_ERROR_MESSAGES.brain_not_configured
      }, 503);
    }

    try {
      const body = await readBody(request);
      const result = url.pathname === "/api/command"
        ? await planOwnerCommand({ command: body.command, language: body.language || "ru", env })
        : await runApprovedAssignment({
            approval: body.approval === true,
            specialistId: body.specialistId,
            brief: body.brief,
            language: body.language || "ru",
            env
          });
      const safe = publicResult(result);
      const status = safe.ok ? 200 : url.pathname === "/api/execute" ? 400 : 502;
      return respond(safe, status);
    } catch (error) {
      const message = error instanceof RequestError
        ? error.message
        : redact(error?.message || SAFE_ERROR_MESSAGES.request_error, env).slice(0, 300);
      return respond({ ok: false, status: "request_error", error: message }, 400);
    }
  }
};

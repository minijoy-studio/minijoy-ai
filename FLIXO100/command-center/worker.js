/**
 * FLIXO 1000 AI — Cloudflare Worker API.
 *
 * Required Worker secrets/variables:
 *   FLIXO_OWNER_TOKEN (secret, long random token)
 *   FLIXO_AI_API_URL   (variable, e.g. https://api.openai.com/v1/responses)
 *   FLIXO_AI_API_KEY   (secret)
 *   FLIXO_AI_MODEL     (variable supported by provider)
 * Optional:
 *   FLIXO_ALLOWED_ORIGINS (comma-separated exact origins; same-origin requests always allowed)
 *
 * Never place secrets in browser code or Git.
 */
import { planOwnerCommand, runApprovedAssignment } from "../director.js";

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const MAX_BODY = 12000;

function json(data, status = 200, cors = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...cors } });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return {};
  const requestOrigin = new URL(request.url).origin;
  const allowed = new Set(
    String(env.FLIXO_ALLOWED_ORIGINS || "")
      .split(",").map(v => v.trim()).filter(Boolean)
  );
  if (origin !== requestOrigin && !allowed.has(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600"
  };
}

function authorized(request, env) {
  const expected = env.FLIXO_OWNER_TOKEN;
  const supplied = request.headers.get("Authorization") || "";
  if (typeof expected !== "string" || expected.length < 32 ||
      !supplied.startsWith("Bearer ")) return false;
  return secretsMatch(expected, supplied.slice(7));
}

function secretsMatch(expected, supplied) {
  const a = new TextEncoder().encode(expected);
  const b = new TextEncoder().encode(supplied);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    diff |= (a[i] || 0) ^ (b[i] || 0);
  }
  return diff === 0;
}

async function readBody(request) {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY) {
    throw new Error("Request body is too large.");
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("Request body must be valid JSON.");
  }
}

function requireObject(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Request body must be a JSON object.");
  }
  return body;
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (cors === null) return json({ ok: false, error: "Origin not allowed." }, 403);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...cors, ...JSON_HEADERS } });
    }

    const respond = (data, status = 200) => json(data, status, cors);
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/api/health") {
      return respond({
        ok: true,
        service: "FLIXO Command Center API",
        aiConfigured: Boolean(env.FLIXO_AI_API_URL && env.FLIXO_AI_API_KEY && env.FLIXO_AI_MODEL),
        ownerAuthConfigured: Boolean(env.FLIXO_OWNER_TOKEN && env.FLIXO_OWNER_TOKEN.length >= 32)
      });
    }

    if (request.method !== "POST" || !["/api/command", "/api/execute"].includes(url.pathname)) {
      return respond({ ok: false, error: "Not found." }, 404);
    }
    if (!authorized(request, env)) return respond({ ok: false, error: "Owner authorization required." }, 401);
    if (!env.FLIXO_AI_API_URL || !env.FLIXO_AI_API_KEY || !env.FLIXO_AI_MODEL) {
      return respond({ ok: false, status: "brain_not_configured", error: "AI provider secrets/configuration are missing." }, 503);
    }

    try {
      const body = requireObject(await readBody(request));
      if (url.pathname === "/api/command") {
        const result = await planOwnerCommand({
          command: body.command,
          language: body.language || "ru",
          env
        });
        return respond(result, result.ok ? 200 : 502);
      }

      const result = await runApprovedAssignment({
        approval: body.approval === true,
        specialistId: body.specialistId,
        brief: body.brief,
        language: body.language || "ru",
        env
      });
      return respond(result, result.ok ? 200 : 400);
    } catch (error) {
      return respond({ ok: false, status: "request_error", error: String(error?.message || error) }, 400);
    }
  }
};

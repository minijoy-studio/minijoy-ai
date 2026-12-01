/**
 * MINIJOY API — Cloudflare Worker
 * Required Worker secrets:
 *   FAL_API_KEY               fal.ai provider key
 *   MINIJOY_API_SECRET        shared secret for trusted server-to-server callers
 *   MINIJOY_USER_TOKEN_SECRET HS256 signing key for end-user JWTs (32+ chars)
 * Optional variables:
 *   MINIJOY_TOKEN_ISSUER      expected `iss` claim (default: minijoy-ai)
 *   MINIJOY_TOKEN_AUDIENCE    expected `aud` claim (default: minijoy-api)
 *   MINIJOY_ALLOWED_ORIGINS   comma-separated exact browser origins for CORS
 *
 * Authentication:
 *   - Trusted services send `x-minijoy-secret: <MINIJOY_API_SECRET>`.
 *   - End users send `Authorization: Bearer <JWT>` signed with
 *     MINIJOY_USER_TOKEN_SECRET (HS256). Tokens must be short-lived and carry
 *     `iss`, `aud`, `sub`, `exp`, and a `scope` claim.
 *
 * Routes:
 *   GET  /health
 *   POST /api/generate              scope: video:generate
 *   GET  /api/status/:requestId     scope: video:read
 *   GET  /api/result/:requestId     scope: video:read
 */

const TEXT_MODEL = "fal-ai/pixverse/v6/text-to-video";
const IMAGE_MODEL = "fal-ai/pixverse/v6/image-to-video";
const MODELS = new Set([TEXT_MODEL, IMAGE_MODEL]);
const ORIGIN = "https://queue.fal.run";

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
}

// CORS reflects only exact allowlisted origins. Never wildcard: the browser
// must not be able to read API responses from an unapproved site.
function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return {};
  const allowed = new Set(
    String(env.MINIJOY_ALLOWED_ORIGINS || "")
      .split(",").map(value => value.trim()).filter(Boolean)
  );
  if (origin !== new URL(request.url).origin && !allowed.has(origin)) return null;
  return {
    "access-control-allow-origin": origin,
    "vary": "Origin",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, x-minijoy-secret, authorization",
    "access-control-max-age": "600",
  };
}

const TOKEN_ISSUER = "minijoy-ai";
const TOKEN_AUDIENCE = "minijoy-api";
const TOKEN_CLOCK_SKEW_SECONDS = 60;
const SCOPES = { generate: "video:generate", read: "video:read" };

function base64UrlBytes(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function base64UrlJson(value) {
  try {
    return JSON.parse(new TextDecoder().decode(base64UrlBytes(value)));
  } catch {
    return null;
  }
}

function audienceMatches(audience, expected) {
  if (typeof audience === "string") return audience === expected;
  return Array.isArray(audience) && audience.includes(expected);
}

function scopesFrom(claims) {
  const scopes = new Set(
    (typeof claims.scope === "string" ? claims.scope : "").split(" ").filter(Boolean)
  );
  if (Array.isArray(claims.scp)) {
    for (const scope of claims.scp) {
      if (typeof scope === "string") scopes.add(scope);
    }
  }
  return scopes;
}

async function verifyUserToken(token, env) {
  const secret = env.MINIJOY_USER_TOKEN_SECRET;
  if (typeof secret !== "string" || secret.length < 32) return null;

  const segments = token.split(".");
  if (segments.length !== 3) return null;
  const [encodedHeader, encodedPayload, encodedSignature] = segments;
  if (!encodedHeader || !encodedPayload || !encodedSignature) return null;

  const header = base64UrlJson(encodedHeader);
  const claims = base64UrlJson(encodedPayload);
  if (!header || !claims || header.alg !== "HS256" ||
      (header.typ !== undefined && header.typ !== "JWT")) return null;

  const now = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp <= now - TOKEN_CLOCK_SKEW_SECONDS) return null;
  if (typeof claims.sub !== "string" || !claims.sub) return null;
  if (claims.iss !== (env.MINIJOY_TOKEN_ISSUER || TOKEN_ISSUER)) return null;
  if (!audienceMatches(claims.aud, env.MINIJOY_TOKEN_AUDIENCE || TOKEN_AUDIENCE)) return null;
  if (typeof claims.nbf === "number" && claims.nbf > now + TOKEN_CLOCK_SKEW_SECONDS) return null;
  if (typeof claims.iat === "number" && claims.iat > now + TOKEN_CLOCK_SKEW_SECONDS) return null;

  let signature;
  try {
    signature = base64UrlBytes(encodedSignature);
  } catch {
    return null;
  }

  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
  );
  const valid = await crypto.subtle.verify(
    "HMAC", key, signature, new TextEncoder().encode(`${encodedHeader}.${encodedPayload}`)
  );
  return valid ? { subject: claims.sub, scopes: scopesFrom(claims) } : null;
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

async function authenticate(request, env) {
  const expected = env.MINIJOY_API_SECRET;
  const supplied = request.headers.get("x-minijoy-secret");
  if (typeof expected === "string" && expected && supplied && secretsMatch(expected, supplied)) {
    return { kind: "service" };
  }

  const header = request.headers.get("authorization") || "";
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match) return null;
  const user = await verifyUserToken(match[1], env);
  return user ? { kind: "user", ...user } : null;
}

function hasScope(auth, scope) {
  return auth.kind === "service" || auth.scopes.has(scope);
}

function validPrompt(prompt) {
  return typeof prompt === "string" &&
    prompt.trim().length > 0 &&
    new TextEncoder().encode(prompt.trim()).length <= 2048;
}

function selectedModel(url) {
  const model = url.searchParams.get("model");
  return MODELS.has(model) ? model : TEXT_MODEL;
}

// Queue responses include canonical URLs. Only accept URLs returned by fal for
// this exact request, and only from fal's queue host (prevents SSRF).
function queueUrl(value, requestId, kind) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.hostname !== "queue.fal.run" ||
        parsed.username || parsed.password || !parsed.pathname.includes(requestId)) {
      return null;
    }
    if (kind === "status" && !parsed.pathname.endsWith("/status")) return null;
    if (kind === "result" && parsed.pathname.endsWith("/status")) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function fallbackQueueUrl(model, requestId, kind) {
  // fal queue status/result URLs use the owner and app segments, not the
  // full multi-segment model endpoint ID.
  const [owner, app] = model.split("/");
  const suffix = kind === "status" ? "/status" : "";
  return `${ORIGIN}/${owner}/${app}/requests/${requestId}${suffix}`;
}

async function falRequest(path, env, init = {}) {
  const response = await fetch(`${ORIGIN}/${path}`, {
    ...init,
    headers: {
      authorization: `Key ${env.FAL_API_KEY}`,
      ...(init.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (cors === null) {
      return json({ ok: false, error: "Origin not allowed" }, 403);
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: { ...cors, "cache-control": "no-store" },
      });
    }

    const respond = (data, status = 200, headers = {}) =>
      json(data, status, { ...cors, ...headers });
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return respond({ ok: true, service: "MINIJOY API", version: "1.1.0" });
    }

    const auth = await authenticate(request, env);
    if (!auth) {
      return respond({ ok: false, error: "Unauthorized" }, 401, {
        "www-authenticate": 'Bearer realm="minijoy-api"',
      });
    }

    if (!env.FAL_API_KEY) {
      return respond({ ok: false, error: "FAL_API_KEY is not configured" }, 500);
    }

    if (url.pathname === "/api/generate" && request.method === "POST") {
      if (!hasScope(auth, SCOPES.generate)) {
        return respond({ ok: false, error: "Token is missing the video:generate scope" }, 403);
      }
      let body;
      try {
        body = await request.json();
      } catch {
        return respond({ ok: false, error: "Request body must be valid JSON" }, 400);
      }

      const mode = body.mode === "image-to-video" ? "image-to-video" : "text-to-video";
      const model = mode === "image-to-video" ? IMAGE_MODEL : TEXT_MODEL;

      if (!validPrompt(body.prompt)) {
        return respond({ ok: false, error: "A prompt of 1–2048 UTF-8 bytes is required" }, 400);
      }

      const input = {
        prompt: body.prompt.trim(),
        resolution: ["360p", "540p", "720p", "1080p"].includes(body.resolution)
          ? body.resolution : "720p",
        duration: Number.isInteger(body.duration) && body.duration >= 1 && body.duration <= 15
          ? body.duration : 5,
        generate_audio_switch: body.generateAudio === true,
        generate_multi_clip_switch: body.multiClip === true,
        enable_safety_checker: true,
      };

      if (typeof body.negativePrompt === "string" && body.negativePrompt.trim()) {
        if (new TextEncoder().encode(body.negativePrompt.trim()).length > 2048) {
          return respond({ ok: false, error: "negativePrompt must be 2048 UTF-8 bytes or less" }, 400);
        }
        input.negative_prompt = body.negativePrompt.trim();
      }

      if (["anime", "3d_animation", "clay", "comic", "cyberpunk"].includes(body.style)) {
        input.style = body.style;
      }

      if (Number.isInteger(body.seed) && body.seed >= 0) {
        input.seed = body.seed;
      }

      if (["enabled", "disabled", "auto"].includes(body.thinkingType)) {
        input.thinking_type = body.thinkingType;
      }

      if (mode === "image-to-video") {
        if (typeof body.imageUrl !== "string" ||
            !/^https:\/\//i.test(body.imageUrl) ||
            body.imageUrl.length > 4096) {
          return respond({ ok: false, error: "A public HTTPS imageUrl is required for image-to-video" }, 400);
        }
        input.image_url = body.imageUrl;
      } else {
        input.aspect_ratio = ["16:9", "4:3", "1:1", "3:4", "9:16", "2:3", "3:2", "21:9"].includes(body.aspectRatio)
          ? body.aspectRatio : "16:9";
      }

      try {
        const { response, data } = await falRequest(model, env, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        });

        if (!response.ok) {
          return respond({
            ok: false,
            error: data.detail || data.message || data.error || "fal.ai request failed",
            providerStatus: response.status,
          }, response.status);
        }

        if (!data.request_id) {
          return respond({ ok: false, error: "fal.ai did not return a request_id" }, 502);
        }

        const statusUrl = queueUrl(data.status_url, data.request_id, "status");
        const responseUrl = queueUrl(data.response_url, data.request_id, "result");
        if (!statusUrl || !responseUrl) {
          return respond({ ok: false, error: "fal.ai returned invalid queue URLs" }, 502);
        }

        return respond({
          ok: true,
          model,
          requestId: data.request_id,
          statusUrl,
          responseUrl,
          status: data.status || "IN_QUEUE",
        }, 202);
      } catch {
        return respond({ ok: false, error: "Could not reach fal.ai. Please retry." }, 502);
      }
    }

    const statusMatch = url.pathname.match(/^\/api\/status\/([a-fA-F0-9-]{16,64})$/);
    if (statusMatch && request.method === "GET") {
      if (!hasScope(auth, SCOPES.read)) {
        return respond({ ok: false, error: "Token is missing the video:read scope" }, 403);
      }
      const requestId = statusMatch[1];
      const model = selectedModel(url);
      const statusUrl = queueUrl(url.searchParams.get("statusUrl"), requestId, "status")
        || fallbackQueueUrl(model, requestId, "status");
      try {
        const { response, data } = await falRequest(
          statusUrl.replace(`${ORIGIN}/`, ""), env
        );
        return respond({ ok: response.ok, ...data }, response.status);
      } catch {
        return respond({ ok: false, error: "Could not reach fal.ai status service" }, 502);
      }
    }

    const resultMatch = url.pathname.match(/^\/api\/result\/([a-fA-F0-9-]{16,64})$/);
    if (resultMatch && request.method === "GET") {
      if (!hasScope(auth, SCOPES.read)) {
        return respond({ ok: false, error: "Token is missing the video:read scope" }, 403);
      }
      const requestId = resultMatch[1];
      const model = selectedModel(url);
      const responseUrl = queueUrl(url.searchParams.get("responseUrl"), requestId, "result")
        || fallbackQueueUrl(model, requestId, "result");
      try {
        const { response, data } = await falRequest(
          responseUrl.replace(`${ORIGIN}/`, ""), env
        );
        return respond({ ok: response.ok, ...data }, response.status);
      } catch {
        return respond({ ok: false, error: "Could not reach fal.ai result service" }, 502);
      }
    }

    return respond({ ok: false, error: "Not found" }, 404);
  },
};

// Deployment trigger: publish the MINIJOY API source from this repository to Cloudflare.

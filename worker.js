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
 *                             (aliases: ALLOWED_ORIGINS, CORS_ALLOWED_ORIGINS)
 *   RATE_LIMIT_MAX            requests per window per client (default: 30)
 *   RATE_LIMIT_WINDOW_MS      window length in ms (default: 60000)
 *   MAX_BODY_BYTES            JSON body cap for /api/* (default: 65536)
 *   MINIJOY_ENV               set to "production" to require a 32+ char shared secret
 *
 * Security behavior:
 *   - CORS is fail-closed and never wildcards.
 *   - /api/* is rate limited per client before authentication.
 *   - JSON bodies over MAX_BODY_BYTES are rejected with 413 before parsing.
 *   - imageUrl must be a public HTTPS URL (no loopback/private/metadata hosts).
 *   - Client-supplied queue URLs must match the canonical model path.
 *   - Provider error bodies are never echoed back to the caller.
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

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...SECURITY_HEADERS,
      ...headers,
    },
  });
}

function allowedOrigins(env) {
  const configured = [env.MINIJOY_ALLOWED_ORIGINS, env.ALLOWED_ORIGINS, env.CORS_ALLOWED_ORIGINS]
    .filter(value => typeof value === "string")
    .join(",");
  return new Set(configured.split(",").map(value => value.trim()).filter(Boolean));
}

// CORS reflects only exact allowlisted origins. Never wildcard: the browser
// must not be able to read API responses from an unapproved site.
function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin) return {};
  if (origin !== new URL(request.url).origin && !allowedOrigins(env).has(origin)) return null;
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
  const scopes = new Set();
  if (typeof claims.scope === "string") {
    for (const scope of claims.scope.split(" ").filter(Boolean)) scopes.add(scope);
  } else if (Array.isArray(claims.scope)) {
    for (const scope of claims.scope) {
      if (typeof scope === "string") scopes.add(scope);
    }
  }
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
      (header.typ !== undefined && String(header.typ).toLowerCase() !== "jwt")) return null;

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

function isProduction(env) {
  return env.MINIJOY_ENV === "production" || env.ENVIRONMENT === "production" ||
    env.NODE_ENV === "production";
}

function serviceSecretReady(env) {
  const secret = env.MINIJOY_API_SECRET;
  if (typeof secret !== "string" || !secret) return false;
  return !isProduction(env) || secret.length >= 32;
}

async function authenticate(request, env) {
  const expected = env.MINIJOY_API_SECRET;
  const supplied = request.headers.get("x-minijoy-secret");
  if (serviceSecretReady(env) && supplied && secretsMatch(expected, supplied)) {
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

const RATE_LIMIT_DEFAULT_MAX = 30;
const RATE_LIMIT_DEFAULT_WINDOW_MS = 60000;
const BODY_LIMIT_DEFAULT = 65536;
const rateLimitBuckets = new Map();

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

// In-isolate buckets are enough for tests and a single Worker isolate. Real
// production limits need Durable Objects, KV, or Cloudflare's rate limiter.
function rateLimitConfig(env) {
  return {
    max: positiveInt(env.RATE_LIMIT_MAX, RATE_LIMIT_DEFAULT_MAX),
    windowMs: positiveInt(env.RATE_LIMIT_WINDOW_MS, RATE_LIMIT_DEFAULT_WINDOW_MS),
  };
}

function clientKey(request) {
  const connectingIp = request.headers.get("cf-connecting-ip");
  if (connectingIp) return connectingIp.trim();
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return "unknown";
}

function rateLimit(request, env) {
  const { max, windowMs } = rateLimitConfig(env);
  const key = clientKey(request);
  const now = Date.now();
  const bucket = rateLimitBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }
  bucket.count += 1;
  if (bucket.count <= max) return null;
  return { retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
}

function pruneRateLimits(now = Date.now()) {
  if (rateLimitBuckets.size < 1000) return;
  for (const [key, bucket] of rateLimitBuckets) {
    if (bucket.resetAt <= now) rateLimitBuckets.delete(key);
  }
}

function bodyLimit(env) {
  return positiveInt(env.MAX_BODY_BYTES, BODY_LIMIT_DEFAULT);
}

async function readJsonBody(request, env) {
  const limit = bodyLimit(env);
  const declared = Number.parseInt(request.headers.get("content-length") || "", 10);
  if (Number.isFinite(declared) && declared > limit) {
    return { error: { status: 413, message: "Request body too large" } };
  }
  const raw = await request.text().catch(() => null);
  if (raw === null) {
    return { error: { status: 400, message: "Request body could not be read" } };
  }
  if (new TextEncoder().encode(raw).length > limit) {
    return { error: { status: 413, message: "Request body too large" } };
  }
  try {
    return { data: JSON.parse(raw) };
  } catch {
    return { error: { status: 400, message: "Request body must be valid JSON" } };
  }
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost", "localhost.localdomain", "ip6-localhost", "ip6-loopback",
  "metadata", "metadata.google.internal", "instance-data", "instance-data.ec2.internal",
]);
const BLOCKED_HOST_SUFFIXES = [
  ".localhost", ".local", ".internal", ".home.arpa",
  ".nip.io", ".sslip.io", ".xip.io", ".lvh.me", ".localtest.me",
];

// WHATWG URL normalises most legacy IPv4 forms; this parser also covers the
// decimal, octal and hex encodings it may leave untouched.
function parseIpv4(host) {
  const parts = host.split(".");
  if (parts.length === 0 || parts.length > 4) return null;
  const values = [];
  for (const part of parts) {
    if (!part) return null;
    let value;
    if (/^0x[0-9a-f]+$/i.test(part)) value = Number.parseInt(part.slice(2), 16);
    else if (/^0[0-7]+$/.test(part)) value = Number.parseInt(part, 8);
    else if (/^\d+$/.test(part)) value = Number.parseInt(part, 10);
    else return null;
    if (!Number.isFinite(value) || value < 0) return null;
    values.push(value);
  }
  let address;
  if (values.length === 1) {
    if (values[0] > 0xffffffff) return null;
    address = values[0];
  } else if (values.length === 2) {
    if (values[0] > 0xff || values[1] > 0xffffff) return null;
    address = values[0] * 0x1000000 + values[1];
  } else if (values.length === 3) {
    if (values[0] > 0xff || values[1] > 0xff || values[2] > 0xffff) return null;
    address = values[0] * 0x1000000 + values[1] * 0x10000 + values[2];
  } else {
    if (values.some(value => value > 0xff)) return null;
    address = values[0] * 0x1000000 + values[1] * 0x10000 + values[2] * 0x100 + values[3];
  }
  return address >>> 0;
}

function inIpv4Range(address, base, maskBits) {
  const mask = maskBits === 0 ? 0 : (0xffffffff << (32 - maskBits)) >>> 0;
  return (address & mask) === (base & mask);
}

function isPublicIpv4(address) {
  const blocked = [
    [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8],
    [0xa9fe0000, 16], [0xac100000, 12], [0xc0000000, 24], [0xc0000200, 24],
    [0xc0a80000, 16], [0xc6120000, 15], [0xc6336400, 24], [0xcb007100, 24],
    [0xe0000000, 4], [0xf0000000, 4],
  ];
  return !blocked.some(([base, bits]) => inIpv4Range(address, base, bits));
}

function isSafeImageUrl(value) {
  if (typeof value !== "string" || value.length > 4096) return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return false;
  // Reject every IPv6 literal; image CDNs use hostnames.
  if (host.startsWith("[") || host.includes(":")) return false;
  if (BLOCKED_HOSTNAMES.has(host)) return false;
  if (BLOCKED_HOST_SUFFIXES.some(suffix => host.endsWith(suffix))) return false;
  const ipv4 = parseIpv4(host);
  return ipv4 === null ? true : isPublicIpv4(ipv4);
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

function canonicalQueuePath(model, requestId, kind) {
  // fal queue status/result URLs use the owner and app segments, not the
  // full multi-segment model endpoint ID.
  const [owner, app] = model.split("/");
  const suffix = kind === "status" ? "/status" : "";
  return `/${owner}/${app}/requests/${requestId}${suffix}`;
}

// Queue responses include canonical URLs. Only accept a URL when it is on
// fal's queue host and its path matches the selected model and request ID.
function queueUrl(value, requestId, kind, model) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.hostname !== "queue.fal.run" ||
        parsed.username || parsed.password) {
      return null;
    }
    if (parsed.port && parsed.port !== "443") return null;
    if (parsed.pathname !== canonicalQueuePath(model, requestId, kind)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function fallbackQueueUrl(model, requestId, kind) {
  return `${ORIGIN}${canonicalQueuePath(model, requestId, kind)}`;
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
        headers: { ...SECURITY_HEADERS, ...cors, "cache-control": "no-store" },
      });
    }

    const respond = (data, status = 200, headers = {}) =>
      json(data, status, { ...cors, ...headers });
    const url = new URL(request.url);
    const isApi = url.pathname.startsWith("/api/");

    // Rate limit before authentication so credential probing cannot burn
    // provider quota or CPU. Preflights are excluded from the count.
    if (isApi) {
      pruneRateLimits();
      const limited = rateLimit(request, env);
      if (limited) {
        return respond({ ok: false, error: "Too many requests" }, 429, {
          "retry-after": String(limited.retryAfter),
        });
      }
      if (["POST", "PUT", "PATCH"].includes(request.method)) {
        const declared = Number.parseInt(request.headers.get("content-length") || "", 10);
        if (Number.isFinite(declared) && declared > bodyLimit(env)) {
          return respond({ ok: false, error: "Request body too large" }, 413);
        }
      }
    }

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
      const parsed = await readJsonBody(request, env);
      if (parsed.error) {
        return respond({ ok: false, error: parsed.error.message }, parsed.error.status);
      }
      const body = parsed.data;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return respond({ ok: false, error: "Request body must be a JSON object" }, 400);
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
        if (!isSafeImageUrl(body.imageUrl)) {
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
          console.error(`fal.ai generate failed with status ${response.status}`);
          return respond({
            ok: false,
            error: "Video provider request failed",
            providerStatus: response.status,
          }, response.status);
        }

        if (!data.request_id) {
          return respond({ ok: false, error: "fal.ai did not return a request_id" }, 502);
        }

        const statusUrl = queueUrl(data.status_url, data.request_id, "status", model);
        const responseUrl = queueUrl(data.response_url, data.request_id, "result", model);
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
      const statusUrl = queueUrl(url.searchParams.get("statusUrl"), requestId, "status", model)
        || fallbackQueueUrl(model, requestId, "status");
      try {
        const { response, data } = await falRequest(
          statusUrl.replace(`${ORIGIN}/`, ""), env
        );
        if (!response.ok) {
          console.error(`fal.ai status failed with status ${response.status}`);
          return respond({
            ok: false,
            error: "Video provider request failed",
            providerStatus: response.status,
          }, response.status);
        }
        return respond({ ok: true, ...data }, response.status);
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
      const responseUrl = queueUrl(url.searchParams.get("responseUrl"), requestId, "result", model)
        || fallbackQueueUrl(model, requestId, "result");
      try {
        const { response, data } = await falRequest(
          responseUrl.replace(`${ORIGIN}/`, ""), env
        );
        if (!response.ok) {
          console.error(`fal.ai result failed with status ${response.status}`);
          return respond({
            ok: false,
            error: "Video provider request failed",
            providerStatus: response.status,
          }, response.status);
        }
        return respond({ ok: true, ...data }, response.status);
      } catch {
        return respond({ ok: false, error: "Could not reach fal.ai result service" }, 502);
      }
    }

    return respond({ ok: false, error: "Not found" }, 404);
  },
};

// Deployment trigger: publish the MINIJOY API source from this repository to Cloudflare.

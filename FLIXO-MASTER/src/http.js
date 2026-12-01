import { createServer } from "node:http";
import { PILOT_CITIES, SERVICE_CATEGORIES } from "./categories.js";
import { ServiceRequestService, toPublicView } from "./service.js";
import { ValidationError } from "./validation.js";

export const SERVICE_NAME = "FLIXO MASTER API";
export const SERVICE_VERSION = "0.1.0";
export const MAX_BODY_BYTES = 64 * 1024;
export const DEFAULT_RATE_LIMIT = 30;
export const DEFAULT_RATE_WINDOW_MS = 60_000;

const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_RATE_LIMIT_BUCKETS = 10_000;

export class HttpError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function createRateLimiter({
  limit = DEFAULT_RATE_LIMIT,
  windowMs = DEFAULT_RATE_WINDOW_MS,
  now = () => Date.now(),
} = {}) {
  const buckets = new Map();

  return {
    check(key) {
      const current = now();
      const bucket = buckets.get(key);

      if (!bucket || current >= bucket.resetAt) {
        if (buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
          for (const [bucketKey, value] of buckets) {
            if (current >= value.resetAt) buckets.delete(bucketKey);
          }
        }
        buckets.set(key, { count: 1, resetAt: current + windowMs });
        return { allowed: true, remaining: limit - 1, retryAfterMs: 0 };
      }
      if (bucket.count >= limit) {
        return { allowed: false, remaining: 0, retryAfterMs: bucket.resetAt - current };
      }
      bucket.count += 1;
      return { allowed: true, remaining: limit - bucket.count, retryAfterMs: 0 };
    },
  };
}

function applyCorsHeaders(req, res, allowedOrigins) {
  const origin = req.headers.origin;
  res.setHeader("vary", "origin");
  if (origin && allowedOrigins.includes(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type");
    res.setHeader("access-control-max-age", "600");
  }
}

function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(body);
}

function sendError(res, status, code, message, headers = {}) {
  sendJson(res, status, { error: { code, message } }, headers);
}

async function readJsonBody(req) {
  const contentType = (req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new HttpError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Content-Type must be application/json.",
    );
  }

  const chunks = [];
  let size = 0;
  let oversized = false;
  // Oversized bodies are drained and discarded so the client receives the 413
  // response instead of a connection reset.
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      oversized = true;
      continue;
    }
    chunks.push(chunk);
  }
  if (oversized) {
    throw new HttpError(
      413,
      "PAYLOAD_TOO_LARGE",
      `Request body must be ${MAX_BODY_BYTES / 1024} KB or smaller.`,
    );
  }
  if (size === 0) {
    throw new HttpError(400, "INVALID_JSON", "Request body is empty.");
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }
}

function clientKey(req, trustProxy) {
  if (trustProxy) {
    const forwarded = req.headers["x-forwarded-for"];
    const first = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    const address = first?.split(",")[0]?.trim();
    if (address) return address;
  }
  return req.socket.remoteAddress ?? "unknown";
}

function createRequestHandler({ service, rateLimiter, allowedOrigins, trustProxy }) {
  return async function handle(req, res) {
    applyCorsHeaders(req, res, allowedOrigins);

    if (req.method === "OPTIONS") {
      res.writeHead(204, { "cache-control": "no-store", "content-length": 0 });
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;

    if (path === "/health") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendError(res, 405, "METHOD_NOT_ALLOWED", "Method not allowed.", { allow: "GET" });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        service: SERVICE_NAME,
        version: SERVICE_VERSION,
        status: "ok",
      });
      return;
    }

    if (!path.startsWith("/api/")) {
      sendError(res, 404, "NOT_FOUND", "Route not found.");
      return;
    }

    const limit = rateLimiter.check(clientKey(req, trustProxy));
    if (!limit.allowed) {
      sendError(res, 429, "RATE_LIMITED", "Too many requests. Try again shortly.", {
        "retry-after": String(Math.max(1, Math.ceil(limit.retryAfterMs / 1000))),
      });
      return;
    }

    if (path === "/api/service-categories") {
      if (req.method !== "GET") {
        sendError(res, 405, "METHOD_NOT_ALLOWED", "Method not allowed.", { allow: "GET" });
        return;
      }
      sendJson(res, 200, { categories: SERVICE_CATEGORIES, cities: PILOT_CITIES });
      return;
    }

    if (path === "/api/service-requests") {
      if (req.method !== "POST") {
        sendError(res, 405, "METHOD_NOT_ALLOWED", "Method not allowed.", { allow: "POST" });
        return;
      }
      const body = await readJsonBody(req);
      const { request, safety } = service.createRequest(body);
      sendJson(res, 201, { request, safety }, {
        location: `/api/service-requests/${request.id}`,
      });
      return;
    }

    const match = /^\/api\/service-requests\/([^/]+)$/.exec(path);
    if (match) {
      if (req.method !== "GET") {
        sendError(res, 405, "METHOD_NOT_ALLOWED", "Method not allowed.", { allow: "GET" });
        return;
      }
      let id;
      try {
        id = decodeURIComponent(match[1]);
      } catch {
        sendError(res, 400, "INVALID_REQUEST_ID", "Service request ID is not valid.");
        return;
      }
      if (!REQUEST_ID.test(id)) {
        sendError(res, 400, "INVALID_REQUEST_ID", "Service request ID is not valid.");
        return;
      }
      const record = service.getRequest(id);
      if (!record) {
        sendError(res, 404, "NOT_FOUND", "Service request not found.");
        return;
      }
      sendJson(res, 200, { request: toPublicView(record), safety: record.safety });
      return;
    }

    sendError(res, 404, "NOT_FOUND", "Route not found.");
  };
}

/**
 * Creates the intake HTTP server. All dependencies are injectable so tests and
 * deployments can swap the store, clock, and rate limiter without changing routes.
 */
export function createIntakeServer({
  service = new ServiceRequestService(),
  rateLimiter = createRateLimiter(),
  allowedOrigins = [],
  trustProxy = false,
  logger = console,
} = {}) {
  const handler = createRequestHandler({ service, rateLimiter, allowedOrigins, trustProxy });

  return createServer((req, res) => {
    handler(req, res).catch((error) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof ValidationError) {
        sendJson(res, 400, {
          error: {
            code: error.code,
            message: error.message,
            fields: error.fields,
          },
        });
        return;
      }
      if (error instanceof HttpError) {
        sendError(res, error.status, error.code, error.message, error.headers);
        return;
      }
      logger.error("Unhandled intake error:", error);
      sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error.");
    });
  });
}

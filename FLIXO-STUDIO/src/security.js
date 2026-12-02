import { createHash, timingSafeEqual } from "node:crypto";

export const MAX_ERROR_LENGTH = 300;

export function timingSafeEqualString(left, right) {
  const a = createHash("sha256").update(String(left)).digest();
  const b = createHash("sha256").update(String(right)).digest();
  return timingSafeEqual(a, b);
}

export function isLoopbackHost(host) {
  const value = String(host || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  return value === "127.0.0.1" || value === "::1" || value === "localhost";
}

export function assertSafeBinding({ host, apiToken }) {
  if (!isLoopbackHost(host) && !apiToken) {
    throw new Error(
      "Refusing to bind to a non-loopback host without STUDIO_API_TOKEN. " +
      "Set STUDIO_API_TOKEN or keep HOST=127.0.0.1."
    );
  }
}

export function safeErrorMessage(error) {
  const raw = typeof error === "string" ? error : error?.message;
  const cleaned = String(raw ?? "Request failed.")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "Request failed.";
  return cleaned.length > MAX_ERROR_LENGTH
    ? `${cleaned.slice(0, MAX_ERROR_LENGTH)}…`
    : cleaned;
}

export function createRateLimiter({ limit, windowMs, maxKeys = 10_000, now = Date.now } = {}) {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new TypeError("limit must be a positive integer.");
  }
  if (!Number.isInteger(windowMs) || windowMs < 1) {
    throw new TypeError("windowMs must be a positive integer.");
  }

  const buckets = new Map();

  function purgeExpired(current) {
    for (const [key, bucket] of buckets) {
      if (current - bucket.start >= windowMs) buckets.delete(key);
    }
  }

  return {
    check(key) {
      const current = now();
      if (buckets.size > maxKeys) purgeExpired(current);

      let bucket = buckets.get(key);
      if (!bucket || current - bucket.start >= windowMs) {
        bucket = { start: current, count: 0 };
        buckets.set(key, bucket);
      }
      bucket.count += 1;

      const allowed = bucket.count <= limit;
      return {
        allowed,
        limit,
        remaining: Math.max(0, limit - bucket.count),
        retryAfter: allowed
          ? 0
          : Math.max(1, Math.ceil((bucket.start + windowMs - current) / 1000))
      };
    },

    get size() {
      return buckets.size;
    }
  };
}

export function clientKey(request, { trustProxy = false } = {}) {
  if (trustProxy) {
    const forwarded = request.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim()) {
      return forwarded.split(",")[0].trim();
    }
  }
  return request.socket?.remoteAddress || "unknown";
}

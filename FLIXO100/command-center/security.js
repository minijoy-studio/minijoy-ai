/**
 * Security helpers for the FLIXO Command Center Worker.
 *
 * Dependency-free so the same code runs in Cloudflare Workers and Node tests.
 */

export const MIN_TOKEN_LENGTH = 32;
export const MAX_BODY_BYTES = 12000;
export const MAX_ERROR_CHARS = 300;

const REDACTION_PATTERNS = [
  /sk-[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b[A-Za-z0-9_-]{32,}\b/g
];

/**
 * Remove configured secret values and secret-shaped fragments from outbound text.
 * Only applied to text the Worker did not author (provider errors, exceptions).
 */
export function redact(text, env) {
  let out = String(text ?? "");
  for (const secret of [env?.FLIXO_OWNER_TOKEN, env?.FLIXO_AI_API_KEY]) {
    if (typeof secret === "string" && secret.length >= 8) out = out.split(secret).join("[redacted]");
  }
  for (const pattern of REDACTION_PATTERNS) out = out.replace(pattern, "[redacted]");
  return out;
}

/**
 * Compare two strings without leaking the position of the first mismatch.
 * Length is not hidden (it is not secret), but the loop always runs to the longest input.
 */
export function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return diff === 0;
}

/**
 * Parse FLIXO_ALLOWED_ORIGINS into an exact-origin set.
 * Wildcards, paths, queries and non-http(s) entries are dropped so the config fails closed.
 */
export function parseAllowedOrigins(env) {
  const origins = new Set();
  for (const entry of String(env?.FLIXO_ALLOWED_ORIGINS || "").split(",")) {
    const value = entry.trim().replace(/\/$/, "");
    if (!value) continue;
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      continue;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
    if (parsed.origin !== value.toLowerCase()) continue;
    origins.add(parsed.origin);
  }
  return origins;
}

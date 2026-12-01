/**
 * Provider Adapter Contract v1 — executable checker (ADR-0003).
 *
 * Dependency-free ESM so the architecture suite can run it against project
 * code without a build step. This module validates shapes and invariants only;
 * it cannot prove runtime behaviour such as timeouts.
 */

export const CANONICAL_FAILURE_STATUSES = Object.freeze([
  "provider_not_configured",
  "provider_error",
  "rate_limited",
  "timeout",
  "invalid_provider_response",
  "empty_response",
  "invalid_input",
]);

export const ADAPTER_KINDS = Object.freeze(["text", "video_queue"]);

export const MAX_ERROR_CHARS = 1000;

const SECRET_KEY_PATTERN = /(api[-_]?key|token|secret|authorization|password)/i;

// Legacy shapes from FLIXO100/brain.js, kept so callers can normalise without
// editing project code. Remove with ARCH-REQ-001.
const LEGACY_STATUS = Object.freeze({
  brain_not_configured: "provider_not_configured",
  empty_model_response: "empty_response",
});

export function normalizeProviderResult(result) {
  if (!result || typeof result !== "object") return result;
  const normalized = { ...result };

  if (typeof normalized.status === "string" && LEGACY_STATUS[normalized.status]) {
    normalized.status = LEGACY_STATUS[normalized.status];
  }

  if (typeof normalized.error !== "string" || !normalized.error) {
    const legacyError = normalized.message ?? normalized.detail;
    if (typeof legacyError === "string" && legacyError) {
      normalized.error = legacyError.slice(0, MAX_ERROR_CHARS);
    }
  }

  if (normalized.status === "provider_not_configured" && !Array.isArray(normalized.missing)) {
    normalized.missing = [];
  }

  return normalized;
}

export function validateProviderResult(input) {
  const errors = [];
  const warnings = [];

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { valid: false, errors: ["result must be a plain object"], warnings };
  }

  if (typeof input.ok !== "boolean") errors.push("ok must be a boolean");
  if (typeof input.status !== "string" || !input.status.trim()) {
    errors.push("status must be a non-empty string");
  }

  if (input.ok === false) {
    if (!CANONICAL_FAILURE_STATUSES.includes(input.status)) {
      errors.push(`status "${input.status}" is not a canonical failure status`);
    }
    if (typeof input.error !== "string" || !input.error.trim()) {
      errors.push("error is required when ok is false");
    } else if (input.error.length > MAX_ERROR_CHARS) {
      errors.push(`error exceeds ${MAX_ERROR_CHARS} characters`);
    }
    if (input.status === "provider_not_configured") {
      if (!Array.isArray(input.missing) || input.missing.length === 0) {
        errors.push("missing must be a non-empty array when status is provider_not_configured");
      } else if (input.missing.some(name => typeof name !== "string" || !name)) {
        errors.push("missing entries must be non-empty strings");
      }
    }
  } else if (input.ok === true && input.error !== undefined) {
    warnings.push("error present on a successful result");
  }

  if (input.externalActionTaken !== false) {
    errors.push("externalActionTaken must be the literal false");
  }

  if (input.httpStatus !== undefined && !Number.isInteger(input.httpStatus)) {
    errors.push("httpStatus must be an integer when present");
  }

  for (const key of Object.keys(input)) {
    if (SECRET_KEY_PATTERN.test(key)) {
      errors.push(`envelope must not expose credential-like key "${key}"`);
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function assertProviderResult(input) {
  const report = validateProviderResult(input);
  if (!report.valid) {
    throw new Error(`Provider result violates ADR-0003: ${report.errors.join("; ")}`);
  }
  return input;
}

const REQUIRED_METHODS = Object.freeze({
  text: ["describe", "health", "generate"],
  video_queue: ["describe", "health", "submit", "poll", "fetchResult"],
});

export function validateProviderAdapter(adapter) {
  const errors = [];

  if (!adapter || typeof adapter !== "object") {
    return { valid: false, errors: ["adapter must be an object"] };
  }
  if (typeof adapter.id !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(adapter.id)) {
    errors.push("id must be a kebab-case string");
  }
  if (!ADAPTER_KINDS.includes(adapter.kind)) {
    errors.push(`kind must be one of: ${ADAPTER_KINDS.join(", ")}`);
  }
  if (!Array.isArray(adapter.requiredConfig) || adapter.requiredConfig.some(n => typeof n !== "string")) {
    errors.push("requiredConfig must be an array of env variable names");
  }
  for (const method of REQUIRED_METHODS[adapter.kind] || []) {
    if (typeof adapter[method] !== "function") {
      errors.push(`${method}() is required for kind "${adapter.kind}"`);
    }
  }

  return { valid: errors.length === 0, errors };
}

export function assertProviderAdapter(adapter) {
  const report = validateProviderAdapter(adapter);
  if (!report.valid) {
    throw new Error(`Adapter violates ADR-0003: ${report.errors.join("; ")}`);
  }
  return adapter;
}

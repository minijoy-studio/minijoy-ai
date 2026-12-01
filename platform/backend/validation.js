import { utf8Length } from "./bytes.js";
import { ValidationError } from "./errors.js";

const DEFAULT_MAX_TEXT = 4000;

function report(issues, field, message) {
  if (Array.isArray(issues)) {
    issues.push({ field, message });
    return undefined;
  }
  throw new ValidationError(message, [{ field, message }]);
}

function toSet(values) {
  if (values instanceof Set) return values;
  if (Array.isArray(values)) return new Set(values);
  throw new TypeError("allowed values must be an array or a Set.");
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function text(value, options = {}, issues) {
  const {
    field = "value",
    required = true,
    min = required ? 1 : 0,
    max = DEFAULT_MAX_TEXT,
    maxBytes,
    trim = true,
    pattern,
    message,
  } = options;

  if (value === undefined || value === null) {
    if (!required) return undefined;
    return report(issues, field, `${field} is required.`);
  }
  if (typeof value !== "string") {
    return report(issues, field, `${field} must be a string.`);
  }

  const normalized = trim ? value.trim() : value;
  if (required && normalized.length === 0) {
    return report(issues, field, `${field} is required.`);
  }
  if (normalized.length < min) {
    return report(issues, field, `${field} must be at least ${min} characters.`);
  }
  if (max !== undefined && max !== null && normalized.length > max) {
    return report(issues, field, `${field} must be ${max} characters or fewer.`);
  }
  if (maxBytes !== undefined && maxBytes !== null && utf8Length(normalized) > maxBytes) {
    return report(issues, field, `${field} must be ${maxBytes} UTF-8 bytes or fewer.`);
  }
  if (pattern && normalized.search(pattern) < 0) {
    return report(issues, field, message || `${field} is invalid.`);
  }
  return normalized;
}

export function optionalText(value, options = {}, issues) {
  if (value === undefined || value === null) return undefined;
  if (options.emptyAsAbsent !== false && typeof value === "string" && value.trim() === "") {
    return undefined;
  }
  return text(value, { ...options, required: false, min: options.min ?? 0 }, issues);
}

export function integer(value, options = {}, issues) {
  const { field = "value", required = true, min, max, message } = options;

  if (value === undefined || value === null) {
    if (!required) return undefined;
    return report(issues, field, `${field} is required.`);
  }
  if (!Number.isInteger(value)) {
    return report(issues, field, message || `${field} must be an integer.`);
  }
  if (min !== undefined && value < min) {
    return report(issues, field, `${field} must be ${min} or greater.`);
  }
  if (max !== undefined && value > max) {
    return report(issues, field, `${field} must be ${max} or less.`);
  }
  return value;
}

export function optionalInteger(value, options = {}, issues) {
  return integer(value, { ...options, required: false }, issues);
}

export function boolean(value, options = {}, issues) {
  const { field = "value", required = true, fallback } = options;

  if (value === undefined || value === null) {
    if (fallback !== undefined) return fallback;
    if (!required) return undefined;
    return report(issues, field, `${field} must be true or false.`);
  }
  if (typeof value !== "boolean") {
    return report(issues, field, `${field} must be true or false.`);
  }
  return value;
}

export function enumValue(value, options = {}, issues) {
  const { field = "value", allowed = [], required = true } = options;
  const values = toSet(allowed);
  const expected = `${field} must be one of: ${[...values].join(", ")}.`;

  if (value === undefined || value === null) {
    if (!required) return undefined;
    return report(issues, field, expected);
  }
  if (!values.has(value)) {
    return report(issues, field, expected);
  }
  return value;
}

/** Return `fallback` for missing or unsupported values instead of an error. */
export function enumValueOr(value, options = {}) {
  const { allowed = [], fallback } = options;
  const values = toSet(allowed);
  if (fallback !== undefined && !values.has(fallback)) {
    throw new TypeError("fallback must be one of the allowed values.");
  }
  return values.has(value) ? value : fallback;
}

export function httpsUrl(value, options = {}, issues) {
  const { field = "value", required = true, max = 4096, allowedHosts } = options;
  const normalized = text(
    value,
    { field, required, max, message: `${field} must be a valid HTTPS URL.` },
    issues,
  );
  if (normalized === undefined) return undefined;

  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    return report(issues, field, `${field} must be a valid HTTPS URL.`);
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return report(issues, field, `${field} must be a valid HTTPS URL.`);
  }
  if (allowedHosts !== undefined) {
    const hosts = toSet(allowedHosts);
    if (!hosts.has(parsed.hostname.toLowerCase())) {
      return report(issues, field, `${field} host is not allowed.`);
    }
  }
  return normalized;
}

export function plainObject(value, options = {}, issues) {
  const { field = "value", required = true } = options;

  if (value === undefined || value === null) {
    if (!required) return undefined;
    return report(issues, field, `${field} is required.`);
  }
  if (!isPlainObject(value)) {
    return report(issues, field, `${field} must be an object.`);
  }
  return value;
}

/** Throw one ValidationError containing every collected issue. */
export function assertValid(issues, message) {
  if (!Array.isArray(issues)) {
    throw new TypeError("issues must be an array.");
  }
  if (issues.length === 0) return;
  throw new ValidationError(message || issues[0].message || "Invalid request.", issues);
}

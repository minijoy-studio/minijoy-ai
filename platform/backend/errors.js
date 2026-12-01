import { utf8Length } from "./bytes.js";

const STATUS_CODES = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  405: "method_not_allowed",
  409: "conflict",
  413: "payload_too_large",
  415: "unsupported_media_type",
  422: "unprocessable_entity",
  429: "too_many_requests",
  500: "internal_error",
  502: "bad_gateway",
  503: "service_unavailable",
};

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

/**
 * An error whose message is safe to return to the caller when `expose` is true.
 * Messages of non-ApiError values and of 5xx ApiErrors are replaced with a
 * generic message so internal details, provider payloads and stack traces never
 * reach the client.
 */
export class ApiError extends Error {
  constructor(message, { status = 500, code, details, cause, expose } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "ApiError";
    this.status = normalizeStatus(status);
    this.code = typeof code === "string" && code ? code : STATUS_CODES[this.status] || "error";
    this.details = details;
    this.expose = typeof expose === "boolean" ? expose : this.status < 500;
  }
}

export class ValidationError extends ApiError {
  constructor(message = "Invalid request.", details = []) {
    super(message, { status: 400, code: "validation_error", details });
    this.name = "ValidationError";
  }
}

export class BadRequestError extends ApiError {
  constructor(message = "Bad request.", options = {}) {
    super(message, { ...options, status: 400, code: options.code || "bad_request" });
    this.name = "BadRequestError";
  }
}

export class UnauthorizedError extends ApiError {
  constructor(message = "Unauthorized.", options = {}) {
    super(message, { ...options, status: 401, code: options.code || "unauthorized" });
    this.name = "UnauthorizedError";
  }
}

export class ForbiddenError extends ApiError {
  constructor(message = "Forbidden.", options = {}) {
    super(message, { ...options, status: 403, code: options.code || "forbidden" });
    this.name = "ForbiddenError";
  }
}

export class NotFoundError extends ApiError {
  constructor(message = "Not found.", options = {}) {
    super(message, { ...options, status: 404, code: options.code || "not_found" });
    this.name = "NotFoundError";
  }
}

export class PayloadTooLargeError extends ApiError {
  constructor(message = "Request body is too large.", options = {}) {
    super(message, { ...options, status: 413, code: options.code || "payload_too_large" });
    this.name = "PayloadTooLargeError";
  }
}

export class UnsupportedMediaTypeError extends ApiError {
  constructor(message = "Unsupported media type.", options = {}) {
    super(message, { ...options, status: 415, code: options.code || "unsupported_media_type" });
    this.name = "UnsupportedMediaTypeError";
  }
}

function normalizeStatus(status) {
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
}

function safeLog(logger, error) {
  try {
    logger?.error?.(error);
  } catch {
    // Logging must never change the HTTP response.
  }
}

function sanitizeDetails(details, maxEntries = 20) {
  if (!Array.isArray(details)) return [];
  const sanitized = [];
  for (const entry of details) {
    if (sanitized.length >= maxEntries) break;
    if (typeof entry === "string") {
      sanitized.push({ message: entry.slice(0, 200) });
      continue;
    }
    const message = typeof entry?.message === "string" ? entry.message.slice(0, 200) : undefined;
    if (!message) continue;
    const field = typeof entry?.field === "string" ? entry.field.slice(0, 100) : undefined;
    sanitized.push(field ? { field, message } : { message });
  }
  return sanitized;
}

/**
 * Convert any thrown value into a status and a client-safe JSON body.
 * The flat `{ ok: false, error }` shape matches the existing project APIs;
 * `code` and `details` are additive fields.
 */
export function toErrorResponse(error, options = {}) {
  const {
    fallbackMessage = "Internal server error.",
    logger = console,
    log = true,
    includeDetails = true,
  } = options;

  const known = error instanceof ApiError;
  const status = known ? normalizeStatus(error.status) : 500;
  const message = known && error.expose && typeof error.message === "string" && error.message
    ? error.message
    : fallbackMessage;

  const body = {
    ok: false,
    error: message,
    code: known ? error.code : "internal_error",
  };

  if (known && includeDetails && status < 500) {
    const details = sanitizeDetails(error.details);
    if (details.length > 0) body.details = details;
  }

  if (log && (!known || status >= 500)) {
    safeLog(logger, error);
  }

  return { status, body };
}

/** Build a fetch/Workers Response for any thrown value. */
export function errorResponse(error, options = {}) {
  const { status, body } = toErrorResponse(error, options);
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...(options.headers || {}) },
  });
}

/** Send a client-safe JSON error through a Node.js http.ServerResponse. */
export function sendErrorResponse(response, error, options = {}) {
  const { status, body } = toErrorResponse(error, options);
  const payload = JSON.stringify(body);
  const headers = {
    ...JSON_HEADERS,
    "content-length": String(utf8Length(payload)),
    ...(status === 413 ? { connection: "close" } : {}),
    ...(options.headers || {}),
  };
  response.writeHead(status, headers);
  response.end(payload);
  return payload;
}

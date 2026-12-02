export class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.headers = headers;
  }
}

export const SECURITY_HEADERS = Object.freeze({
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()"
});

export function sendJson(response, status, payload, headers = {}) {
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers
  });
  response.end(JSON.stringify(payload));
}

export function sendMethodNotAllowed(response, allow) {
  sendJson(response, 405, { ok: false, error: "Method not allowed." }, {
    allow: allow.join(", ")
  });
}

function requireJsonContentType(request) {
  const header = request.headers["content-type"];
  const type = typeof header === "string"
    ? header.split(";")[0].trim().toLowerCase()
    : "";
  if (type !== "application/json") {
    request.resume();
    throw new HttpError(415, "Content-Type must be application/json.");
  }
}

export async function readJson(request, maxBytes) {
  requireJsonContentType(request);

  const declared = Number(request.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) {
    request.resume();
    throw new HttpError(413, `Request body must be ${maxBytes} bytes or fewer.`);
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      request.resume();
      throw new HttpError(413, `Request body must be ${maxBytes} bytes or fewer.`);
    }
    chunks.push(chunk);
  }

  if (size === 0) return {};

  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Request body must be valid JSON.");
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "Request body must be a JSON object.");
  }
  return parsed;
}

import { utf8Length } from "./bytes.js";

export const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

export function jsonHeaders(extra = {}) {
  return { "content-type": JSON_CONTENT_TYPE, "cache-control": "no-store", ...extra };
}

function hasBody(status) {
  return status !== 204 && status !== 304;
}

/** Send a JSON response through a Node.js http.ServerResponse. */
export function sendJson(response, status, payload, extraHeaders = {}) {
  if (!hasBody(status)) {
    response.writeHead(status, jsonHeaders(extraHeaders));
    response.end();
    return "";
  }
  const body = JSON.stringify(payload);
  response.writeHead(status, jsonHeaders({
    "content-length": String(utf8Length(body)),
    ...extraHeaders,
  }));
  response.end(body);
  return body;
}

/** Build a fetch/Workers Response carrying a JSON body. */
export function jsonResponse(payload, status = 200, extraHeaders = {}) {
  if (!hasBody(status)) {
    return new Response(null, { status, headers: jsonHeaders(extraHeaders) });
  }
  return new Response(JSON.stringify(payload), {
    status,
    headers: jsonHeaders(extraHeaders),
  });
}

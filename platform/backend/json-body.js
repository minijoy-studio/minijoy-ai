import {
  BadRequestError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
} from "./errors.js";

export const DEFAULT_MAX_JSON_BYTES = 64 * 1024;

const decoder = new TextDecoder("utf-8", { fatal: true });

export function isJsonContentType(value) {
  if (typeof value !== "string") return false;
  const mediaType = value.split(";", 1)[0].trim().toLowerCase();
  return mediaType === "application/json" ||
    /^application\/[a-z0-9!#$&^_.+-]+\+json$/.test(mediaType);
}

function getHeader(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === "function") {
    const value = headers.get(name);
    return value === null ? undefined : value;
  }
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(value)) return value.join(", ");
  return value === null ? undefined : value;
}

function resolveOptions(options = {}) {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object.");
  }
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_JSON_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new TypeError("maxBytes must be a positive integer.");
  }
  return {
    maxBytes,
    allowEmpty: options.allowEmpty === true,
    requireJsonContentType: options.requireJsonContentType !== false,
    rejectEncoded: options.rejectEncoded !== false,
    requireObject: options.requireObject === true,
    contentType: options.contentType,
  };
}

function assertContentType(contentType, options) {
  if (!options.requireJsonContentType) return;
  if (!isJsonContentType(contentType)) {
    throw new UnsupportedMediaTypeError("Content-Type must be application/json.");
  }
}

function assertEncoding(headers, options) {
  if (!options.rejectEncoded) return;
  const encoding = getHeader(headers, "content-encoding");
  if (typeof encoding === "string" && encoding.trim() &&
      encoding.trim().toLowerCase() !== "identity") {
    throw new UnsupportedMediaTypeError("Content-Encoding is not supported.");
  }
}

function assertContentLength(headers, options) {
  const raw = getHeader(headers, "content-length");
  if (raw === undefined) return;
  const declared = Number(raw);
  if (Number.isSafeInteger(declared) && declared > options.maxBytes) {
    throw new PayloadTooLargeError();
  }
}

function readNodeBytes(request, maxBytes) {
  if (!request || typeof request.on !== "function") {
    return Promise.reject(new TypeError("expected a Node.js readable request."));
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    const cleanup = () => {
      request.removeListener("data", onData);
      request.removeListener("end", onEnd);
      request.removeListener("error", onError);
      request.removeListener("aborted", onAborted);
      request.removeListener("close", onClose);
    };
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const onData = (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.byteLength;
      if (size > maxBytes) {
        request.pause?.();
        settle(reject, new PayloadTooLargeError());
        return;
      }
      chunks.push(buffer);
    };
    const onEnd = () => settle(resolve, Buffer.concat(chunks, size));
    const onError = () => settle(reject, new BadRequestError("Unable to read request body."));
    const onAborted = () => settle(reject, new BadRequestError("Request body was aborted."));
    const onClose = () => {
      if (!request.complete && !settled) {
        settle(reject, new BadRequestError("Request body was aborted."));
      }
    };

    if (request.readableEnded) {
      settle(reject, new BadRequestError("Request body has already been read."));
      return;
    }
    request.on("data", onData);
    request.on("end", onEnd);
    request.on("error", onError);
    request.on("aborted", onAborted);
    request.on("close", onClose);
  });
}

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError("request body produced a non-binary chunk.");
}

function concatBytes(chunks, size) {
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function readWebStreamBytes(stream, maxBytes) {
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = toBytes(value);
      if (chunk.byteLength === 0) continue;
      size += chunk.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new PayloadTooLargeError();
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof PayloadTooLargeError) throw error;
    throw new BadRequestError("Unable to read request body.");
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The lock may already be released after cancel().
    }
  }

  return concatBytes(chunks, size);
}

async function readAsyncIterableBytes(stream, maxBytes) {
  const chunks = [];
  let size = 0;

  try {
    for await (const value of stream) {
      const chunk = toBytes(value);
      if (chunk.byteLength === 0) continue;
      size += chunk.byteLength;
      if (size > maxBytes) throw new PayloadTooLargeError();
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof PayloadTooLargeError) throw error;
    throw new BadRequestError("Unable to read request body.");
  }

  return concatBytes(chunks, size);
}

async function readStreamBytes(stream, maxBytes) {
  if (stream && typeof stream.getReader === "function") {
    return readWebStreamBytes(stream, maxBytes);
  }
  if (stream && typeof stream[Symbol.asyncIterator] === "function") {
    return readAsyncIterableBytes(stream, maxBytes);
  }
  throw new TypeError("request.body must be a readable stream.");
}

function emptyBody(options) {
  if (options.allowEmpty) return undefined;
  throw new BadRequestError("Request body must be valid JSON.");
}

function parseJsonBytes(bytes, options) {
  if (!bytes || bytes.byteLength === 0) return emptyBody(options);

  let source;
  try {
    source = decoder.decode(bytes);
  } catch {
    throw new BadRequestError("Request body must be valid UTF-8.");
  }
  if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
  if (source.trim() === "") return emptyBody(options);

  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new BadRequestError("Request body must be valid JSON.");
  }

  if (options.requireObject &&
      (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))) {
    throw new BadRequestError("Request body must be a JSON object.");
  }
  return parsed;
}

/**
 * Read a Node.js request body as raw bytes with a hard byte limit.
 * Useful for proxy routes that forward the body without parsing it.
 */
export async function readBodyBytes(request, options = {}) {
  const resolved = resolveOptions(options);
  const headers = request?.headers;
  assertEncoding(headers, resolved);
  assertContentLength(headers, resolved);
  return readNodeBytes(request, resolved.maxBytes);
}

/** Read and parse a JSON body from a Node.js http.IncomingMessage. */
export async function readJsonBody(request, options = {}) {
  const resolved = resolveOptions(options);
  const contentType = resolved.contentType ?? getHeader(request?.headers, "content-type");
  const bytes = await readBodyBytes(request, options);
  if (bytes.byteLength > 0) assertContentType(contentType, resolved);
  return parseJsonBytes(bytes, resolved);
}

/** Read and parse a JSON body from a fetch Request (Workers and Node 20+). */
export async function readJsonRequest(request, options = {}) {
  const resolved = resolveOptions(options);
  if (!request || typeof request !== "object") {
    throw new TypeError("readJsonRequest expects a Request-like object.");
  }

  if (request.bodyUsed) {
    throw new BadRequestError("Request body has already been read.");
  }
  if (request.body === null || request.body === undefined) {
    if (resolved.allowEmpty) return undefined;
    throw new BadRequestError("Request body must be valid JSON.");
  }

  const contentType = resolved.contentType ?? getHeader(request.headers, "content-type");
  assertEncoding(request.headers, resolved);
  assertContentLength(request.headers, resolved);

  const bytes = await readStreamBytes(request.body, resolved.maxBytes);
  if (bytes.byteLength > 0) assertContentType(contentType, resolved);
  return parseJsonBytes(bytes, resolved);
}

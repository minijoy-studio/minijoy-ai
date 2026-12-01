import test from "node:test";
import assert from "node:assert/strict";
import {
  ApiError,
  BadRequestError,
  PayloadTooLargeError,
  ValidationError,
  errorResponse,
  sendErrorResponse,
  toErrorResponse,
} from "../errors.js";

function fakeResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: "",
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(body = "") {
      this.body = body;
    },
  };
}

test("4xx ApiError messages and details are exposed", () => {
  const result = toErrorResponse(new ValidationError("name is required.", [
    { field: "name", message: "name is required." },
  ]), { logger: null });

  assert.deepEqual(result, {
    status: 400,
    body: {
      ok: false,
      error: "name is required.",
      code: "validation_error",
      details: [{ field: "name", message: "name is required." }],
    },
  });
});

test("5xx ApiError messages are replaced with a generic message and logged", () => {
  const logged = [];
  const result = toErrorResponse(
    new ApiError("database password rejected", { status: 500 }),
    { logger: { error: error => logged.push(error) } },
  );

  assert.equal(result.status, 500);
  assert.deepEqual(result.body, {
    ok: false,
    error: "Internal server error.",
    code: "internal_error",
  });
  assert.equal(logged.length, 1);
  assert.doesNotMatch(JSON.stringify(result.body), /password/);
});

test("5xx ApiError can opt in to a public message", () => {
  const result = toErrorResponse(
    new ApiError("AI provider is not configured.", { status: 503, expose: true }),
    { logger: null },
  );

  assert.equal(result.status, 503);
  assert.equal(result.body.error, "AI provider is not configured.");
  assert.equal(result.body.code, "service_unavailable");
});

test("unexpected errors never leak their message, stack or status", () => {
  const logged = [];
  const internal = new Error("upstream secret token=abc123");
  internal.status = 401;
  internal.stack = "Error: upstream secret token=abc123\n    at internal.js:1:1";

  const result = toErrorResponse(internal, { logger: { error: error => logged.push(error) } });

  assert.equal(result.status, 500);
  assert.deepEqual(result.body, {
    ok: false,
    error: "Internal server error.",
    code: "internal_error",
  });
  assert.equal(logged.length, 1);
  assert.doesNotMatch(JSON.stringify(result.body), /abc123|internal\.js/);
});

test("error causes are logged but never serialized", () => {
  const logged = [];
  const cause = new Error("provider payload with secret");
  const error = new ApiError("Upstream request failed.", {
    status: 502,
    expose: true,
    cause,
  });

  const result = toErrorResponse(error, { logger: { error: value => logged.push(value) } });

  assert.equal(result.body.error, "Upstream request failed.");
  assert.equal(logged.length, 1);
  assert.equal(logged[0].cause, cause);
  assert.doesNotMatch(JSON.stringify(result.body), /provider payload/);
});

test("details are sanitized, truncated and capped", () => {
  const details = [
    "plain string issue",
    { field: "f".repeat(150), message: "m".repeat(300) },
    { field: 42, message: 42 },
    null,
    ...Array.from({ length: 30 }, (_, index) => ({ field: `field${index}`, message: `issue${index}` })),
  ];
  const result = toErrorResponse(new BadRequestError("Invalid request.", { details }), { logger: null });

  assert.equal(result.body.details.length, 20);
  assert.deepEqual(result.body.details[0], { message: "plain string issue" });
  assert.equal(result.body.details[1].field.length, 100);
  assert.equal(result.body.details[1].message.length, 200);
  assert.deepEqual(result.body.details[2], { field: "field0", message: "issue0" });
  assert.ok(result.body.details.every(entry => typeof entry.message === "string"));
});

test("details can be disabled and the fallback message customized", () => {
  const result = toErrorResponse(
    new PayloadTooLargeError("Body is too large.", { details: [{ field: "body", message: "too large" }] }),
    { logger: null, includeDetails: false },
  );
  assert.equal(result.status, 413);
  assert.equal(result.body.code, "payload_too_large");
  assert.equal(result.body.details, undefined);

  const custom = toErrorResponse(new Error("secret"), {
    logger: null,
    fallbackMessage: "Something went wrong.",
  });
  assert.equal(custom.body.error, "Something went wrong.");
});

test("a throwing logger cannot break the response", () => {
  const result = toErrorResponse(new Error("boom"), {
    logger: { error() { throw new Error("logger failed"); } },
  });
  assert.equal(result.status, 500);
  assert.equal(result.body.error, "Internal server error.");
});

test("errorResponse builds a no-store JSON Response", async () => {
  const response = errorResponse(new ValidationError("bad input", [{ field: "x", message: "bad" }]), {
    logger: null,
  });

  assert.equal(response.status, 400);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    ok: false,
    error: "bad input",
    code: "validation_error",
    details: [{ field: "x", message: "bad" }],
  });
});

test("sendErrorResponse writes status, length and connection close for 413", () => {
  const response = fakeResponse();
  sendErrorResponse(response, new PayloadTooLargeError(), { logger: null });

  assert.equal(response.statusCode, 413);
  assert.equal(response.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(response.headers.connection, "close");
  assert.equal(Number(response.headers["content-length"]), Buffer.byteLength(response.body));
  assert.deepEqual(JSON.parse(response.body), {
    ok: false,
    error: "Request body is too large.",
    code: "payload_too_large",
  });
});

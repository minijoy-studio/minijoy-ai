import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import {
  DEFAULT_MAX_JSON_BYTES,
  isJsonContentType,
  readBodyBytes,
  readJsonBody,
  readJsonRequest,
} from "../json-body.js";
import {
  BadRequestError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
} from "../errors.js";

function nodeRequest(chunks, { headers = {}, method = "POST" } = {}) {
  const request = Readable.from(chunks.map(chunk => Buffer.from(chunk)));
  request.headers = { "content-type": "application/json", ...headers };
  request.method = method;
  return request;
}

function webRequest(body, headers = { "content-type": "application/json" }) {
  return new Request("https://api.test/items", { method: "POST", headers, body });
}

function stubRequest({ headers = {}, body, bodyUsed = false }) {
  return { headers: new Headers(headers), body, bodyUsed };
}

function streamOf(text) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

test("isJsonContentType accepts JSON and structured suffix types", () => {
  assert.equal(isJsonContentType("application/json"), true);
  assert.equal(isJsonContentType("Application/JSON; charset=utf-8"), true);
  assert.equal(isJsonContentType("application/problem+json"), true);
  assert.equal(isJsonContentType("application/vnd.api+json; charset=utf-8"), true);
  assert.equal(isJsonContentType("text/plain"), false);
  assert.equal(isJsonContentType("application/json-patch"), false);
  assert.equal(isJsonContentType(undefined), false);
});

test("Node: parses a valid JSON body", async () => {
  const body = await readJsonBody(nodeRequest(['{"name":"bear","count":3}']));
  assert.deepEqual(body, { name: "bear", count: 3 });
});

test("Node: rejects empty and whitespace-only bodies by default", async () => {
  for (const chunks of [[], ["   "]]) {
    await assert.rejects(readJsonBody(nodeRequest(chunks)), error => {
      assert.ok(error instanceof BadRequestError);
      assert.equal(error.status, 400);
      assert.equal(error.message, "Request body must be valid JSON.");
      return true;
    });
  }
  assert.equal(await readJsonBody(nodeRequest([]), { allowEmpty: true }), undefined);
});

test("Node: rejects malformed JSON and invalid UTF-8", async () => {
  await assert.rejects(readJsonBody(nodeRequest(["{not json"])), /valid JSON/);
  await assert.rejects(readJsonBody(nodeRequest([Buffer.from([0xff, 0xfe])])), /valid UTF-8/);
});

test("Node: accepts a UTF-8 BOM", async () => {
  const body = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"a":1}')]);
  assert.deepEqual(await readJsonBody(nodeRequest([body])), { a: 1 });
});

test("Node: enforces the Content-Type requirement", async () => {
  await assert.rejects(
    readJsonBody(nodeRequest(["{}"], { headers: { "content-type": "text/plain" } })),
    error => error instanceof UnsupportedMediaTypeError && error.status === 415,
  );
  await assert.rejects(
    readJsonBody(nodeRequest(["{}"], { headers: { "content-type": undefined } })),
    error => error instanceof UnsupportedMediaTypeError,
  );
  assert.deepEqual(
    await readJsonBody(nodeRequest(["{}"], { headers: { "content-type": "application/problem+json" } })),
    {},
  );
  assert.deepEqual(
    await readJsonBody(
      nodeRequest(["{}"], { headers: { "content-type": "text/plain" } }),
      { requireJsonContentType: false },
    ),
    {},
  );
});

test("Node: rejects an oversized declared Content-Length before reading", async () => {
  const request = nodeRequest(["{}"], { headers: { "content-length": "1000" } });
  await assert.rejects(readJsonBody(request, { maxBytes: 10 }), error => {
    assert.ok(error instanceof PayloadTooLargeError);
    assert.equal(error.status, 413);
    return true;
  });
});

test("Node: limits bytes, not characters", async () => {
  const payload = '{"p":"ééé"}';
  const bytes = Buffer.byteLength(payload);
  assert.deepEqual(await readJsonBody(nodeRequest([payload]), { maxBytes: bytes }), { p: "ééé" });
  await assert.rejects(
    readJsonBody(nodeRequest([payload]), { maxBytes: bytes - 1 }),
    error => error instanceof PayloadTooLargeError,
  );
});

test("Node: rejects encoded request bodies", async () => {
  await assert.rejects(
    readJsonBody(nodeRequest(["{}"], { headers: { "content-encoding": "gzip" } })),
    error => error instanceof UnsupportedMediaTypeError,
  );
  assert.deepEqual(
    await readJsonBody(
      nodeRequest(["{}"], { headers: { "content-encoding": "gzip" } }),
      { rejectEncoded: false },
    ),
    {},
  );
});

test("Node: maps stream failures to a generic 400 without leaking details", async () => {
  const request = new Readable({
    read() {
      this.destroy(new Error("socket failure with secret"));
    },
  });
  request.headers = { "content-type": "application/json" };

  await assert.rejects(readJsonBody(request), error => {
    assert.ok(error instanceof BadRequestError);
    assert.equal(error.status, 400);
    assert.doesNotMatch(error.message, /secret/);
    return true;
  });
});

test("Node: rejects a body that was already consumed", async () => {
  const request = nodeRequest(['{"a":1}']);
  await new Promise(resolve => request.resume().on("end", resolve));
  await assert.rejects(readJsonBody(request), /already been read/);
});

test("Node: requireObject accepts objects only", async () => {
  await assert.rejects(
    readJsonBody(nodeRequest(["[1,2]"]), { requireObject: true }),
    /must be a JSON object/,
  );
  await assert.rejects(
    readJsonBody(nodeRequest(["null"]), { requireObject: true }),
    /must be a JSON object/,
  );
  assert.deepEqual(await readJsonBody(nodeRequest(['{"a":1}']), { requireObject: true }), { a: 1 });
});

test("Node: readBodyBytes returns raw bytes and applies the same limit", async () => {
  const bytes = await readBodyBytes(
    nodeRequest(["plain text"], { headers: { "content-type": "text/plain" } }),
    { maxBytes: 20 },
  );
  assert.equal(Buffer.from(bytes).toString("utf8"), "plain text");
  await assert.rejects(
    readBodyBytes(nodeRequest(["0123456789"]), { maxBytes: 5 }),
    error => error instanceof PayloadTooLargeError,
  );
});

test("options are validated for both runtimes", async () => {
  await assert.rejects(readJsonBody(nodeRequest(["{}"]), { maxBytes: 0 }), /positive integer/);
  await assert.rejects(readJsonBody(nodeRequest(["{}"]), { maxBytes: 1.5 }), /positive integer/);
  assert.equal(DEFAULT_MAX_JSON_BYTES, 64 * 1024);
});

test("fetch: parses a valid JSON Request", async () => {
  assert.deepEqual(await readJsonRequest(webRequest('{"a":1}')), { a: 1 });
});

test("fetch: rejects wrong content type, malformed JSON and invalid UTF-8", async () => {
  await assert.rejects(
    readJsonRequest(webRequest("{}", { "content-type": "text/plain" })),
    error => error instanceof UnsupportedMediaTypeError,
  );
  await assert.rejects(readJsonRequest(webRequest("{oops")), /valid JSON/);
  await assert.rejects(
    readJsonRequest(webRequest(new Uint8Array([0xff, 0xfe]))),
    /valid UTF-8/,
  );
});

test("fetch: enforces the byte limit while streaming", async () => {
  const payload = JSON.stringify({ text: "x".repeat(100) });
  await assert.rejects(
    readJsonRequest(webRequest(payload), { maxBytes: 32 }),
    error => error instanceof PayloadTooLargeError && error.status === 413,
  );
});

test("fetch: rejects an oversized declared Content-Length before reading", async () => {
  const request = stubRequest({
    headers: { "content-type": "application/json", "content-length": "1000" },
    body: streamOf("{}"),
  });
  await assert.rejects(
    readJsonRequest(request, { maxBytes: 10 }),
    error => error instanceof PayloadTooLargeError,
  );
});

test("fetch: handles empty, missing and consumed bodies", async () => {
  await assert.rejects(
    readJsonRequest(new Request("https://api.test/items")),
    /valid JSON/,
  );
  assert.equal(
    await readJsonRequest(new Request("https://api.test/items"), { allowEmpty: true }),
    undefined,
  );

  const consumed = webRequest('{"a":1}');
  await consumed.text();
  await assert.rejects(readJsonRequest(consumed), /already been read/);
});

test("fetch: rejects encoded bodies unless disabled", async () => {
  const request = stubRequest({
    headers: { "content-type": "application/json", "content-encoding": "gzip" },
    body: streamOf("{}"),
  });
  await assert.rejects(
    readJsonRequest(request),
    error => error instanceof UnsupportedMediaTypeError,
  );

  const accepted = stubRequest({
    headers: { "content-type": "application/json", "content-encoding": "gzip" },
    body: streamOf("{}"),
  });
  assert.deepEqual(await readJsonRequest(accepted, { rejectEncoded: false }), {});
});

test("fetch: maps stream failures to a generic 400", async () => {
  const request = stubRequest({
    headers: { "content-type": "application/json" },
    body: new ReadableStream({
      pull(controller) {
        controller.error(new Error("network failure with secret"));
      },
    }),
  });
  await assert.rejects(readJsonRequest(request), error => {
    assert.ok(error instanceof BadRequestError);
    assert.doesNotMatch(error.message, /secret/);
    return true;
  });
});

test("fetch: supports async-iterable bodies", async () => {
  async function* chunks() {
    yield new TextEncoder().encode('{"a":');
    yield new TextEncoder().encode("1}");
  }
  const request = stubRequest({
    headers: { "content-type": "application/json" },
    body: chunks(),
  });
  assert.deepEqual(await readJsonRequest(request), { a: 1 });
});

test("fetch: requireObject and BOM handling", async () => {
  await assert.rejects(
    readJsonRequest(webRequest("[1,2]"), { requireObject: true }),
    /must be a JSON object/,
  );
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"a":1}')]);
  assert.deepEqual(await readJsonRequest(webRequest(bom)), { a: 1 });
});

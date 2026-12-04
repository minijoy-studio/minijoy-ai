import test from "node:test";
import assert from "node:assert/strict";
import { JSON_CONTENT_TYPE, jsonHeaders, jsonResponse, sendJson } from "../http.js";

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

test("jsonHeaders applies JSON and no-store defaults", () => {
  assert.deepEqual(jsonHeaders(), {
    "content-type": JSON_CONTENT_TYPE,
    "cache-control": "no-store",
  });
  assert.equal(jsonHeaders({ "x-test": "1" })["x-test"], "1");
});

test("sendJson writes a byte-accurate JSON response", () => {
  const response = fakeResponse();
  sendJson(response, 201, { message: "héllo" });

  assert.equal(response.statusCode, 201);
  assert.equal(response.headers["content-type"], JSON_CONTENT_TYPE);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.equal(Number(response.headers["content-length"]), Buffer.byteLength(response.body));
  assert.deepEqual(JSON.parse(response.body), { message: "héllo" });
});

test("sendJson omits the body for 204 responses", () => {
  const response = fakeResponse();
  assert.equal(sendJson(response, 204, { ignored: true }), "");
  assert.equal(response.statusCode, 204);
  assert.equal(response.body, "");
});

test("jsonResponse builds a fetch Response with the same headers", async () => {
  const response = jsonResponse({ ok: true }, 202);

  assert.equal(response.status, 202);
  assert.equal(response.headers.get("content-type"), JSON_CONTENT_TYPE);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { ok: true });
});

test("jsonResponse handles 204 without a body", async () => {
  const response = jsonResponse({ ignored: true }, 204);
  assert.equal(response.status, 204);
  assert.equal(await response.text(), "");
});

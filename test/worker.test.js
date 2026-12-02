import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

const SECRET = "test-secret-0123456789abcdef0123456789";
const KEY = "test-fal-key";
const ID = "12345678-1234-4234-8234-123456789abc";
const MODEL = "fal-ai/pixverse/v6/text-to-video";
const STATUS_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}/status`;
const RESPONSE_URL = `https://queue.fal.run/fal-ai/pixverse/requests/${ID}`;

function request(path, { method = "GET", body, secret = SECRET } = {}) {
  const headers = new Headers();
  if (secret) headers.set("x-minijoy-secret", secret);
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request(`https://minijoy.test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function env(overrides = {}) {
  return { MINIJOY_API_SECRET: SECRET, FAL_API_KEY: KEY, ...overrides };
}

test("health is public and returns service status", async () => {
  const response = await worker.fetch(request("/health"), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true, service: "MINIJOY API", version: "1.1.0",
  });
});

test("private API rejects requests without the shared secret", async () => {
  const response = await worker.fetch(request("/api/generate", {
    method: "POST", body: { prompt: "A friendly cartoon bear" }, secret: null,
  }), env());
  assert.equal(response.status, 401);
});

test("generation rejects an empty prompt before contacting fal", async () => {
  const response = await worker.fetch(request("/api/generate", {
    method: "POST", body: { prompt: "   " },
  }), env());
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /prompt/i);
});

test("generation submits supported PixVerse settings and returns canonical queue URLs", async () => {
  const originalFetch = globalThis.fetch;
  let calledUrl;
  let calledBody;
  let calledAuthorization;
  globalThis.fetch = async (url, init) => {
    calledUrl = String(url);
    calledBody = JSON.parse(init.body);
    calledAuthorization = init.headers.authorization;
    return Response.json({
      request_id: ID,
      status: "IN_QUEUE",
      status_url: STATUS_URL,
      response_url: RESPONSE_URL,
    }, { status: 200 });
  };
  try {
    const response = await worker.fetch(request("/api/generate", {
      method: "POST",
      body: {
        prompt: "A friendly cartoon bear explores a forest",
        duration: 10,
        resolution: "1080p",
        aspectRatio: "16:9",
        style: "3d_animation",
        generateAudio: true,
      },
    }), env());
    const data = await response.json();
    assert.equal(response.status, 202);
    assert.equal(calledUrl, `https://queue.fal.run/${MODEL}`);
    assert.equal(calledAuthorization, `Key ${KEY}`);
    assert.equal(calledBody.duration, 10);
    assert.equal(calledBody.resolution, "1080p");
    assert.equal(calledBody.generate_audio_switch, true);
    assert.equal(calledBody.style, "3d_animation");
    assert.equal(data.requestId, ID);
    assert.equal(data.statusUrl, STATUS_URL);
    assert.equal(data.responseUrl, RESPONSE_URL);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("generation rejects queue URLs from an untrusted host", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    request_id: ID,
    status_url: `https://attacker.example/${ID}/status`,
    response_url: RESPONSE_URL,
  });
  try {
    const response = await worker.fetch(request("/api/generate", {
      method: "POST", body: { prompt: "A cartoon bear" },
    }), env());
    assert.equal(response.status, 502);
    assert.match((await response.json()).error, /queue URLs/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("status polling follows fal's canonical status URL", async () => {
  const originalFetch = globalThis.fetch;
  let calledUrl;
  let calledAuthorization;
  globalThis.fetch = async (url, init) => {
    calledUrl = String(url);
    calledAuthorization = init.headers.authorization;
    return Response.json({ status: "COMPLETED", request_id: ID });
  };
  try {
    const path = `/api/status/${ID}?model=${encodeURIComponent(MODEL)}&statusUrl=${encodeURIComponent(STATUS_URL)}`;
    const response = await worker.fetch(request(path), env());
    assert.equal(response.status, 200);
    assert.equal((await response.json()).status, "COMPLETED");
    assert.equal(calledUrl, STATUS_URL);
    assert.equal(calledAuthorization, `Key ${KEY}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("result retrieval follows fal's canonical response URL", async () => {
  const originalFetch = globalThis.fetch;
  let calledUrl;
  globalThis.fetch = async url => {
    calledUrl = String(url);
    return Response.json({ video: { url: "https://cdn.example/video.mp4" } });
  };
  try {
    const path = `/api/result/${ID}?model=${encodeURIComponent(MODEL)}&responseUrl=${encodeURIComponent(RESPONSE_URL)}`;
    const response = await worker.fetch(request(path), env());
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(calledUrl, RESPONSE_URL);
    assert.equal(data.video.url, "https://cdn.example/video.mp4");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

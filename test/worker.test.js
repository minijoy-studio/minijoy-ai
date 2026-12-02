import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

const SECRET = "test-secret";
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

async function withFetch(handler, run) {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (...args) => {
    calls += 1;
    return handler(...args);
  };
  try {
    return { value: await run(), calls };
  } finally {
    globalThis.fetch = original;
  }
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

test("CORS preflight is answered without the shared secret", async () => {
  const response = await worker.fetch(request("/api/generate", { method: "OPTIONS", secret: null }), {});
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.match(response.headers.get("access-control-allow-headers"), /x-minijoy-secret/);
  assert.match(response.headers.get("access-control-allow-methods"), /POST/);
});

test("unknown routes return 404 once authenticated", async () => {
  const response = await worker.fetch(request("/api/unknown"), env());
  assert.equal(response.status, 404);
  assert.match((await response.json()).error, /not found/i);
});

test("status and result routes also require the shared secret", async () => {
  for (const path of [`/api/status/${ID}`, `/api/result/${ID}`]) {
    const response = await worker.fetch(request(path, { secret: null }), env());
    assert.equal(response.status, 401, path);
  }
});

test("a missing FAL_API_KEY fails loudly instead of calling fal", async () => {
  const { value, calls } = await withFetch(
    () => assert.fail("fal must not be called without a key"),
    () => worker.fetch(request("/api/generate", {
      method: "POST", body: { prompt: "A bear" },
    }), { MINIJOY_API_SECRET: SECRET }),
  );
  assert.equal(value.status, 500);
  assert.match((await value.json()).error, /FAL_API_KEY/);
  assert.equal(calls, 0);
});

test("prompts are bounded to 2048 UTF-8 bytes, not characters", async () => {
  const response = await worker.fetch(request("/api/generate", {
    method: "POST", body: { prompt: "é".repeat(1025) },
  }), env());
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /2048/);
});

test("negative prompts are trimmed when valid and rejected when oversized", async () => {
  let calledBody;
  const { value } = await withFetch(async (url, init) => {
    calledBody = JSON.parse(init.body);
    return Response.json({ request_id: ID, status_url: STATUS_URL, response_url: RESPONSE_URL });
  }, () => worker.fetch(request("/api/generate", {
    method: "POST", body: { prompt: "A bear", negativePrompt: "  blurry, low detail  " },
  }), env()));
  assert.equal(value.status, 202);
  assert.equal(calledBody.negative_prompt, "blurry, low detail");

  const oversized = await worker.fetch(request("/api/generate", {
    method: "POST", body: { prompt: "A bear", negativePrompt: "x".repeat(2049) },
  }), env());
  assert.equal(oversized.status, 400);
  assert.match((await oversized.json()).error, /negativePrompt/);
});

test("seed and thinking type are forwarded only when valid", async () => {
  let calledBody;
  const submit = (body) => withFetch(async (url, init) => {
    calledBody = JSON.parse(init.body);
    return Response.json({ request_id: ID, status_url: STATUS_URL, response_url: RESPONSE_URL });
  }, () => worker.fetch(request("/api/generate", {
    method: "POST", body: { prompt: "A bear", ...body },
  }), env()));

  await submit({ seed: 42, thinkingType: "enabled" });
  assert.equal(calledBody.seed, 42);
  assert.equal(calledBody.thinking_type, "enabled");

  await submit({ seed: -1, thinkingType: "turbo" });
  assert.equal("seed" in calledBody, false);
  assert.equal("thinking_type" in calledBody, false);
});

test("image-to-video requires a public HTTPS image and omits aspect ratio", async () => {
  for (const imageUrl of [undefined, "http://cdn.example/bear.png", "bear.png"]) {
    const response = await worker.fetch(request("/api/generate", {
      method: "POST", body: { mode: "image-to-video", prompt: "A bear", imageUrl },
    }), env());
    assert.equal(response.status, 400, String(imageUrl));
  }

  let calledUrl;
  let calledBody;
  const { value } = await withFetch(async (url, init) => {
    calledUrl = String(url);
    calledBody = JSON.parse(init.body);
    return Response.json({ request_id: ID, status_url: STATUS_URL, response_url: RESPONSE_URL });
  }, () => worker.fetch(request("/api/generate", {
    method: "POST",
    body: {
      mode: "image-to-video", prompt: "A bear",
      imageUrl: "https://cdn.example/bear.png", aspectRatio: "9:16",
    },
  }), env()));

  assert.equal(value.status, 202);
  assert.equal(calledUrl, "https://queue.fal.run/fal-ai/pixverse/v6/image-to-video");
  assert.equal(calledBody.image_url, "https://cdn.example/bear.png");
  assert.equal("aspect_ratio" in calledBody, false);
});

test("fal errors are passed through with the provider status", async () => {
  const { value } = await withFetch(
    async () => Response.json({ detail: "invalid api key" }, { status: 401 }),
    () => worker.fetch(request("/api/generate", { method: "POST", body: { prompt: "A bear" } }), env()),
  );
  assert.equal(value.status, 401);
  const data = await value.json();
  assert.equal(data.ok, false);
  assert.equal(data.error, "invalid api key");
  assert.equal(data.providerStatus, 401);
});

test("a fal response without a request_id is rejected", async () => {
  const { value } = await withFetch(
    async () => Response.json({ status: "IN_QUEUE" }),
    () => worker.fetch(request("/api/generate", { method: "POST", body: { prompt: "A bear" } }), env()),
  );
  assert.equal(value.status, 502);
  assert.match((await value.json()).error, /request_id/);
});

test("status polling ignores an untrusted statusUrl and uses fal's canonical URL", async () => {
  let calledUrl;
  const { value } = await withFetch(async url => {
    calledUrl = String(url);
    return Response.json({ status: "IN_QUEUE" });
  }, () => worker.fetch(request(
    `/api/status/${ID}?statusUrl=${encodeURIComponent(`https://attacker.example/${ID}/status`)}`,
  ), env()));
  assert.equal(value.status, 200);
  assert.equal(calledUrl, STATUS_URL);
});

test("result retrieval ignores an untrusted responseUrl and uses fal's canonical URL", async () => {
  let calledUrl;
  const { value } = await withFetch(async url => {
    calledUrl = String(url);
    return Response.json({ video: { url: "https://cdn.example/video.mp4" } });
  }, () => worker.fetch(request(
    `/api/result/${ID}?responseUrl=${encodeURIComponent(`https://attacker.example/${ID}`)}`,
  ), env()));
  assert.equal(value.status, 200);
  assert.equal(calledUrl, RESPONSE_URL);
});

test("malformed request ids do not match the status or result routes", async () => {
  for (const path of ["/api/status/abc", `/api/result/${ID}x`]) {
    const response = await worker.fetch(request(path), env());
    assert.equal(response.status, 404, path);
  }
});


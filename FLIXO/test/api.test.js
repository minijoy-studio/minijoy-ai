import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { handleFlixoRequest } from "../api.js";

const MAX_BODY_BYTES = 64 * 1024;

let server;
let baseUrl;

before(async () => {
  server = createServer((request, response) => {
    handleFlixoRequest(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

function request(path, { method = "GET", body, headers } = {}) {
  const init = { method };
  if (headers) init.headers = headers;
  if (body !== undefined) {
    init.headers = { "content-type": "application/json", ...(headers || {}) };
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return fetch(baseUrl + path, init);
}

async function postPlan(body) {
  const response = await request("/api/films/plan", { method: "POST", body });
  return { response, data: await response.json() };
}

const validInput = {
  title: "The Last Lighthouse",
  premise: "A retiring keeper keeps one light burning for a boat that never returns.",
  genre: "Drama",
  durationMinutes: 5,
  characters: [
    {
      name: "Mara",
      description: "A 60-year-old lighthouse keeper with weathered hands.",
      visualContinuity: "Grey bun, navy wool coat, brass lantern."
    }
  ]
};

test("health endpoint is public, uncached JSON", async () => {
  const response = await request("/api/health");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    ok: true,
    service: "FLIXO AI",
    capability: "film-planning",
    videoGeneration: "not-connected"
  });
});

test("health endpoint does not expose runtime configuration", async () => {
  const response = await request("/api/health");
  const text = await response.text();
  assert.doesNotMatch(text, /secret|token|api[_-]?key|MINIJOY|FAL/i);
});

test("valid plan request returns 201 with a complete scene schedule", async () => {
  const { response, data } = await postPlan(validInput);
  assert.equal(response.status, 201);
  assert.equal(data.ok, true);

  const { plan } = data;
  assert.equal(plan.schemaVersion, "1.0.0");
  assert.equal(plan.status, "planning");
  assert.equal(plan.title, validInput.title);
  assert.equal(plan.durationMinutes, 5);
  assert.equal(plan.totalSeconds, 300);
  assert.equal(plan.sceneCount, 20);
  assert.equal(plan.scenes.length, 20);
  assert.equal(plan.production.generationStatus, "not_connected");

  let cursor = 0;
  plan.scenes.forEach((scene, index) => {
    assert.equal(scene.number, index + 1);
    assert.equal(scene.id, `scene_${String(index + 1).padStart(3, "0")}`);
    assert.equal(scene.startSeconds, cursor);
    assert.equal(scene.endSeconds, cursor + scene.durationSeconds);
    assert.ok(scene.durationSeconds >= 5 && scene.durationSeconds <= 60);
    cursor = scene.endSeconds;
  });
  assert.equal(cursor, plan.totalSeconds);
  assert.equal(plan.characters[0].id, "char_1");
});

test("invalid JSON body is rejected with 400", async () => {
  const { response, data } = await postPlan("{not json");
  assert.equal(response.status, 400);
  assert.equal(data.ok, false);
  assert.match(data.error, /valid JSON/i);
});

test("empty body is rejected with 400", async () => {
  const { response, data } = await postPlan("");
  assert.equal(response.status, 400);
  assert.match(data.error, /valid JSON/i);
});

test("JSON null and array bodies are rejected with 400", async () => {
  for (const body of ["null", "[]", '"just a string"', "42"]) {
    const { response } = await postPlan(body);
    assert.equal(response.status, 400, `body ${body} should be a client error`);
  }
});

test("body larger than the 64 KiB limit is rejected with 413", async () => {
  const oversized = JSON.stringify({ ...validInput, padding: "x".repeat(MAX_BODY_BYTES) });
  assert.ok(Buffer.byteLength(oversized) > MAX_BODY_BYTES);
  const { response, data } = await postPlan(oversized);
  assert.equal(response.status, 413);
  assert.equal(data.ok, false);
  assert.match(data.error, /too large/i);
});

test("size limit is enforced before JSON parsing", async () => {
  const { response, data } = await postPlan("{" + "x".repeat(MAX_BODY_BYTES));
  assert.equal(response.status, 413);
  assert.match(data.error, /too large/i);
});

test("body just under the limit is still processed", async () => {
  const padding = "x".repeat(48 * 1024);
  const body = JSON.stringify({ ...validInput, padding });
  assert.ok(Buffer.byteLength(body) < MAX_BODY_BYTES);
  const { response } = await postPlan(body);
  assert.equal(response.status, 201);
});

test("server keeps serving after an oversized request", async () => {
  await postPlan(JSON.stringify({ ...validInput, padding: "x".repeat(MAX_BODY_BYTES) }));
  const response = await request("/api/health");
  assert.equal(response.status, 200);
});

test("missing or blank required text fields are rejected with 400", async () => {
  const cases = [
    [{ ...validInput, title: undefined }, /title/],
    [{ ...validInput, title: "   " }, /title/],
    [{ ...validInput, title: 42 }, /title/],
    [{ ...validInput, premise: "" }, /premise/],
    [{ ...validInput, genre: null }, /genre/]
  ];
  for (const [body, pattern] of cases) {
    const { response, data } = await postPlan(body);
    assert.equal(response.status, 400, JSON.stringify(body).slice(0, 120));
    assert.match(data.error, pattern);
  }
});

test("over-long text fields are rejected with 400", async () => {
  const { response, data } = await postPlan({ ...validInput, premise: "a".repeat(4001) });
  assert.equal(response.status, 400);
  assert.match(data.error, /4000/);

  const longTitle = await postPlan({ ...validInput, title: "a".repeat(161) });
  assert.equal(longTitle.response.status, 400);
  assert.match(longTitle.data.error, /160/);
});

test("unsupported durationMinutes is rejected with 400", async () => {
  for (const durationMinutes of [0, 1, 7, 31, 60, "30min", true]) {
    const { response, data } = await postPlan({ ...validInput, durationMinutes });
    assert.equal(response.status, 400, `durationMinutes=${durationMinutes}`);
    assert.match(data.error, /durationMinutes/);
  }
});

test("sceneSeconds outside 5-60 or non-integer is rejected with 400", async () => {
  for (const sceneSeconds of [4, 61, 7.5, 0, -15]) {
    const { response, data } = await postPlan({ ...validInput, sceneSeconds });
    assert.equal(response.status, 400, `sceneSeconds=${sceneSeconds}`);
    assert.match(data.error, /sceneSeconds/);
  }
  const ok = await postPlan({ ...validInput, sceneSeconds: 60 });
  assert.equal(ok.response.status, 201);
  assert.equal(ok.data.plan.sceneCount, 5);
});

test("numeric strings and null are coerced rather than rejected (documented gap)", async () => {
  const stringDuration = await postPlan({ ...validInput, durationMinutes: "30" });
  assert.equal(stringDuration.response.status, 201);
  assert.equal(stringDuration.data.plan.durationMinutes, 30);

  const stringSceneSeconds = await postPlan({ ...validInput, sceneSeconds: "15" });
  assert.equal(stringSceneSeconds.response.status, 201);
  assert.equal(stringSceneSeconds.data.plan.targetSceneSeconds, 15);

  const nullDuration = await postPlan({ ...validInput, durationMinutes: null });
  assert.equal(nullDuration.response.status, 201);
  assert.equal(nullDuration.data.plan.durationMinutes, 30);
});

test("character validation errors are rejected with 400", async () => {
  const notArray = await postPlan({ ...validInput, characters: { name: "Mara" } });
  assert.equal(notArray.response.status, 400);
  assert.match(notArray.data.error, /characters/);

  const tooMany = await postPlan({
    ...validInput,
    characters: Array.from({ length: 21 }, (_, index) => ({
      name: `Actor ${index}`,
      description: "A character."
    }))
  });
  assert.equal(tooMany.response.status, 400);
  assert.match(tooMany.data.error, /20/);

  const longName = await postPlan({
    ...validInput,
    characters: [{ name: "a".repeat(81), description: "A character." }]
  });
  assert.equal(longName.response.status, 400);
  assert.match(longName.data.error, /characters\[0\]\.name/);
});

test("duplicate character names are rejected (currently 422, not 400)", async () => {
  const { response, data } = await postPlan({
    ...validInput,
    characters: [
      { name: "Mara", description: "The keeper." },
      { name: "mara", description: "The keeper again." }
    ]
  });
  assert.equal(response.status, 422);
  assert.match(data.error, /Duplicate character name/);
});

test("unknown routes and methods return 404 JSON", async () => {
  const cases = [
    ["/api/unknown", "GET"],
    ["/api/health", "POST"],
    ["/api/health/", "GET"],
    ["/api/films/plan", "GET"],
    ["/api/films/plan", "PUT"],
    ["/api/films/plan", "DELETE"]
  ];
  for (const [path, method] of cases) {
    const response = await request(path, { method });
    assert.equal(response.status, 404, `${method} ${path}`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { ok: false, error: "Route not found." });
  }
});

test("scene prompt route reports the missing storage dependency with 501", async () => {
  const response = await request("/api/films/film_1/scenes/3/prompt", { method: "POST" });
  assert.equal(response.status, 501);
  const data = await response.json();
  assert.equal(data.ok, false);
  assert.match(data.error, /storage/i);
});

test("scene prompt route rejects non-numeric scene ids with 404", async () => {
  for (const path of [
    "/api/films/film_1/scenes/abc/prompt",
    "/api/films/film_1/scenes/-1/prompt",
    "/api/films/film_1/scenes/1.5/prompt",
    "/api/films//scenes/1/prompt"
  ]) {
    const response = await request(path, { method: "POST" });
    assert.equal(response.status, 404, path);
  }
});

test("error responses never include stack traces or internal paths", async () => {
  const response = await request("/api/films/plan", { method: "POST", body: { title: "" } });
  assert.equal(response.status, 400);
  const text = await response.text();
  assert.doesNotMatch(text, /\bat .+\.js:\d+|node:internal|stack/i);
  assert.doesNotMatch(text, /\/workspace|\/home\//);
});

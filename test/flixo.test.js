/**
 * Independent QA coverage for the FLIXO film-planning module and HTTP API.
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createFilmPlan, buildScenePrompt } from "../FLIXO/film-pipeline.js";
import { handleFlixoRequest } from "../FLIXO/api.js";

let server;
let base;

before(async () => {
  server = createServer((req, res) => handleFlixoRequest(req, res));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
});

function validInput(overrides = {}) {
  return {
    title: "The Last Bear",
    premise: "A young bear crosses a frozen valley to find its family.",
    genre: "adventure",
    durationMinutes: 30,
    sceneSeconds: 15,
    language: "en",
    characters: [
      {
        name: "Mira",
        description: "A small brown bear with a red scarf.",
        visualContinuity: "Brown fur, red scarf, amber eyes.",
      },
    ],
    ...overrides,
  };
}

async function post(path, body) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("FLIXO: a 30-minute plan schedules exactly 1800 seconds", () => {
  const plan = createFilmPlan(validInput());
  assert.equal(plan.status, "planning");
  assert.equal(plan.durationMinutes, 30);
  assert.equal(plan.totalSeconds, 1800);
  assert.equal(plan.sceneCount, 120);
  assert.equal(plan.scenes.length, 120);
  assert.equal(plan.scenes[0].startSeconds, 0);
  assert.equal(plan.scenes.at(-1).endSeconds, 1800);
  assert.equal(plan.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0), 1800);
  assert.equal(plan.characters[0].id, "char_1");
});

test("FLIXO: duration and scene length validation rejects unsafe values", () => {
  assert.throws(() => createFilmPlan(validInput({ durationMinutes: 7 })), RangeError);
  assert.throws(() => createFilmPlan(validInput({ sceneSeconds: 4 })), RangeError);
  assert.throws(() => createFilmPlan(validInput({ sceneSeconds: 61 })), RangeError);
  assert.throws(() => createFilmPlan(validInput({ sceneSeconds: 7.5 })), RangeError);
});

test("FLIXO: duplicate character names are rejected case-insensitively", () => {
  assert.throws(() => createFilmPlan(validInput({
    characters: [
      { name: "Mira", description: "First." },
      { name: "mira", description: "Second." },
    ],
  })), /Duplicate character name/);
});

test("FLIXO: more than 20 characters and missing fields are rejected", () => {
  const tooMany = Array.from({ length: 21 }, (_, index) => ({
    name: `Character ${index}`,
    description: "A character.",
  }));
  assert.throws(() => createFilmPlan(validInput({ characters: tooMany })), TypeError);
  assert.throws(() => createFilmPlan(validInput({ title: "" })), TypeError);
});

test("FLIXO: null and array inputs fail with a clear object error", () => {
  assert.throws(() => createFilmPlan(null), /input must be an object/);
  assert.throws(() => createFilmPlan([]), /input must be an object/);
});

test("FLIXO: scene prompts repeat character continuity", () => {
  const plan = createFilmPlan(validInput());
  const scene = plan.scenes[0];
  scene.characterIds = [plan.characters[0].id];
  scene.location = "Frozen valley";
  scene.action = "Mira looks toward the ridge.";
  const prompt = buildScenePrompt(plan, scene);
  assert.match(prompt, /Character continuity:/);
  assert.match(prompt, /Mira: Brown fur, red scarf, amber eyes\./);
  assert.match(prompt, /Scene 1 of 120/);
  assert.match(prompt, /Maintain consistent character identity/);
});

test("FLIXO API: health is public", async () => {
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.capability, "film-planning");
});

test("FLIXO API: a valid plan returns 201", async () => {
  const response = await post("/api/films/plan", validInput());
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.plan.sceneCount, 120);
});

test("FLIXO API: invalid JSON, null body and invalid fields return 400", async () => {
  const invalidJson = await post("/api/films/plan", "{not-json");
  assert.equal(invalidJson.status, 400);

  const nullBody = await post("/api/films/plan", "null");
  assert.equal(nullBody.status, 400);
  const nullText = await nullBody.text();
  assert.equal(nullText.includes("Cannot read properties"), false, nullText);

  const invalidField = await post("/api/films/plan", validInput({ durationMinutes: 7 }));
  assert.equal(invalidField.status, 400);
});

test("FLIXO API: oversized bodies return 413", async () => {
  const response = await post("/api/films/plan", {
    ...validInput(),
    premise: "a".repeat(70_000),
  });
  assert.equal(response.status, 413);
});

test("FLIXO API: unknown routes and unconnected prompt generation are explicit", async () => {
  const missing = await fetch(`${base}/api/unknown`);
  assert.equal(missing.status, 404);

  const prompt = await post("/api/films/abc/scenes/1/prompt", {});
  assert.equal(prompt.status, 501);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createStudioServer } from "../src/app.js";
import { createPlanStore } from "../src/plans/store.js";
import { STUDIO } from "../src/capabilities.js";
import { createFilmPlan } from "../../FLIXO/film-pipeline.js";

const BRIEF = {
  title: "The Last Signal",
  premise: "A radio operator hears a voice from a town that no longer exists.",
  genre: "Detective & Mystery",
  durationMinutes: 5,
  sceneSeconds: 15,
  characters: [
    { name: "Mara", description: "A tired radio operator in her forties." },
    { name: "The Voice", description: "A warm, distant voice with no visible body." }
  ]
};

async function withStudio(run, { store = createPlanStore() } = {}) {
  const server = createStudioServer({ store });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  try {
    return await run(`http://127.0.0.1:${port}`, { store });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

function postJson(base, path, body) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

async function createPlan(base, brief = BRIEF) {
  const response = await postJson(base, "/api/studio/plans", brief);
  assert.equal(response.status, 201);
  return response.json();
}

test("GET /health reports a healthy planning-only studio", async () => {
  await withStudio(async base => {
    const response = await fetch(`${base}/health`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("cache-control"), "no-store");

    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.service, STUDIO.service);
    assert.equal(body.status, "healthy");
    assert.equal(body.mode, "planning-only");
    assert.equal(body.pipeline.module, "FLIXO/film-pipeline.js");
    assert.equal(body.providers.video, "not-connected");
    assert.ok(Number.isFinite(Date.parse(body.time)));
  });
});

test("GET /health rejects unsupported methods", async () => {
  await withStudio(async base => {
    const response = await fetch(`${base}/health`, { method: "POST" });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET");
    assert.equal((await response.json()).ok, false);
  });
});

test("GET /api/studio/capabilities advertises pipeline limits", async () => {
  await withStudio(async base => {
    const response = await fetch(`${base}/api/studio/capabilities`);
    assert.equal(response.status, 200);

    const body = await response.json();
    assert.deepEqual(body.durations, [...STUDIO.durations]);
    assert.deepEqual(body.sceneSeconds, { ...STUDIO.sceneSeconds });
    assert.deepEqual(body.suggestedGenres, [...STUDIO.suggestedGenres]);
    assert.equal(body.providers.video, "not-connected");
    assert.ok(body.limitations.some(line => /not rendered films/i.test(line)));
  });
});

test("declared capabilities stay in sync with the FLIXO pipeline", () => {
  const minimal = { title: "Sync", premise: "A test premise.", genre: "Drama" };
  for (const durationMinutes of STUDIO.durations) {
    assert.doesNotThrow(
      () => createFilmPlan({ ...minimal, durationMinutes }),
      `pipeline should accept ${durationMinutes} minutes`
    );
  }
  assert.throws(() => createFilmPlan({ ...minimal, durationMinutes: 7 }), RangeError);

  assert.doesNotThrow(
    () => createFilmPlan({ ...minimal, durationMinutes: 5, sceneSeconds: STUDIO.sceneSeconds.min })
  );
  assert.doesNotThrow(
    () => createFilmPlan({ ...minimal, durationMinutes: 5, sceneSeconds: STUDIO.sceneSeconds.max })
  );
  assert.throws(
    () => createFilmPlan({ ...minimal, durationMinutes: 5, sceneSeconds: STUDIO.sceneSeconds.min - 1 }),
    RangeError
  );
  assert.throws(
    () => createFilmPlan({ ...minimal, durationMinutes: 5, sceneSeconds: STUDIO.sceneSeconds.max + 1 }),
    RangeError
  );
});

test("studio version matches package.json", async () => {
  const packageJson = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8")
  );
  assert.equal(STUDIO.version, packageJson.version);
});

test("POST /api/studio/plans creates an exact-duration plan", async () => {
  await withStudio(async base => {
    const response = await postJson(base, "/api/studio/plans", BRIEF);
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("cache-control"), "no-store");

    const body = await response.json();
    assert.match(body.planId, /^plan_[0-9a-f-]{36}$/);
    assert.equal(body.plan.title, BRIEF.title);
    assert.equal(body.plan.schemaVersion, "1.0.0");
    assert.equal(body.plan.status, "planning");
    assert.equal(body.plan.totalSeconds, 300);
    assert.equal(body.plan.sceneCount, 20);
    assert.equal(body.plan.characters.length, 2);
    assert.equal(body.plan.production.generationStatus, "not_connected");

    const scheduled = body.plan.scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0);
    assert.equal(scheduled, 300);
  });
});

test("GET /api/studio/plans/:id returns the stored plan", async () => {
  await withStudio(async base => {
    const created = await createPlan(base);

    const response = await fetch(`${base}/api/studio/plans/${created.planId}`);
    assert.equal(response.status, 200);

    const body = await response.json();
    assert.equal(body.planId, created.planId);
    assert.equal(body.createdAt, created.createdAt);
    assert.deepEqual(body.plan, created.plan);
  });
});

test("GET /api/studio/plans/:id returns 404 for an unknown plan", async () => {
  await withStudio(async base => {
    const response = await fetch(`${base}/api/studio/plans/plan_missing`);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).ok, false);
  });
});

test("plan creation returns 400 for invalid input", async () => {
  await withStudio(async base => {
    const response = await postJson(base, "/api/studio/plans", { ...BRIEF, title: "   " });
    assert.equal(response.status, 400);

    const body = await response.json();
    assert.equal(body.ok, false);
    assert.match(body.error, /title/i);
  });
});

test("plan creation returns 400 for malformed JSON", async () => {
  await withStudio(async base => {
    const response = await fetch(`${base}/api/studio/plans`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{"
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /valid JSON/i);
  });
});

test("plan creation returns 413 for oversized bodies", async () => {
  await withStudio(async base => {
    const response = await postJson(base, "/api/studio/plans", {
      ...BRIEF,
      premise: "a".repeat(70 * 1024)
    });
    assert.equal(response.status, 413);
    assert.match((await response.json()).error, /64 \* 1024|bytes or fewer/i);
  });
});

test("plan collection rejects unsupported methods", async () => {
  await withStudio(async base => {
    const response = await fetch(`${base}/api/studio/plans`);
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "POST");
  });
});

test("POST scene prompt reuses the pipeline and applies scene overrides", async () => {
  await withStudio(async base => {
    const created = await createPlan(base);

    const response = await postJson(
      base,
      `/api/studio/plans/${created.planId}/scenes/1/prompt`,
      {
        action: "Mara tunes the dial and hears static.",
        location: "A cramped radio booth.",
        characterIds: ["char_1"]
      }
    );
    assert.equal(response.status, 200);

    const body = await response.json();
    assert.equal(body.planId, created.planId);
    assert.equal(body.sceneNumber, 1);
    assert.match(body.prompt, /Film: The Last Signal/);
    assert.match(body.prompt, /Scene 1 of 20/);
    assert.match(body.prompt, /Location: A cramped radio booth\./);
    assert.match(body.prompt, /Action: Mara tunes the dial and hears static\./);
    assert.match(body.prompt, /Mara: A tired radio operator in her forties\./);
    assert.match(body.prompt, /consistent character identity/i);
  });
});

test("scene prompt returns 404 for a scene outside the plan", async () => {
  await withStudio(async base => {
    const created = await createPlan(base);

    const response = await postJson(
      base,
      `/api/studio/plans/${created.planId}/scenes/999/prompt`,
      {}
    );
    assert.equal(response.status, 404);
    assert.match((await response.json()).error, /Scene 999/);
  });
});

test("scene prompt rejects character IDs that are not in the plan", async () => {
  await withStudio(async base => {
    const created = await createPlan(base);

    const response = await postJson(
      base,
      `/api/studio/plans/${created.planId}/scenes/1/prompt`,
      { characterIds: ["char_99"] }
    );
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /characters in this plan/i);
  });
});

test("studio UI is served with a strict content security policy", async () => {
  await withStudio(async base => {
    const response = await fetch(`${base}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.match(response.headers.get("content-security-policy"), /default-src 'self'/);
    assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'none'/);

    const html = await response.text();
    assert.match(html, /FLIXO/);
    assert.match(html, /AI STUDIO/);
    assert.match(html, /id="plan-form"/);
    assert.match(html, /src="\/app\.js"/);
  });
});

test("static serving does not escape the public directory", async () => {
  await withStudio(async base => {
    const response = await fetch(`${base}/..%2f..%2fpackage.json`);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).ok, false);
  });
});

test("plan store evicts the oldest record and expires stale plans", () => {
  let clock = 1_000;
  const store = createPlanStore({ max: 2, ttlMs: 100, now: () => clock });

  const first = store.save({ title: "A" });
  clock += 50;
  const second = store.save({ title: "B" });
  const third = store.save({ title: "C" });

  assert.equal(store.size, 2);
  assert.equal(store.get(first.id), null);
  assert.ok(store.get(second.id));
  assert.ok(store.get(third.id));

  clock += 101;
  assert.equal(store.get(third.id), null);
});

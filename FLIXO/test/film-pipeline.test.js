import test from "node:test";
import assert from "node:assert/strict";
import { buildScenePrompt, createFilmPlan } from "../film-pipeline.js";

const input = {
  title: "The Last Lighthouse",
  premise: "A retiring keeper keeps one light burning for a boat that never returns.",
  genre: "Drama",
  characters: [
    { name: "Mara", description: "A lighthouse keeper with weathered hands." },
    {
      name: "Ivo",
      description: "A young harbour pilot.",
      visualContinuity: "Cropped red hair, oilskin jacket."
    }
  ]
};

test("scene schedule covers the exact target duration for every supported combination", () => {
  for (const durationMinutes of [5, 10, 15, 20, 30]) {
    for (const sceneSeconds of [5, 15, 30, 60]) {
      const plan = createFilmPlan({ ...input, durationMinutes, sceneSeconds });
      const total = durationMinutes * 60;

      assert.equal(plan.totalSeconds, total);
      assert.equal(plan.sceneCount, Math.ceil(total / sceneSeconds));
      assert.equal(plan.scenes.length, plan.sceneCount);

      let cursor = 0;
      for (const scene of plan.scenes) {
        assert.equal(scene.startSeconds, cursor);
        assert.equal(scene.endSeconds, cursor + scene.durationSeconds);
        assert.ok(scene.durationSeconds > 0);
        assert.ok(Math.abs(scene.durationSeconds - total / plan.sceneCount) < 1);
        cursor = scene.endSeconds;
      }
      assert.equal(cursor, total);
    }
  }
});

test("scene ids, numbers, and acts are ordered and complete", () => {
  const plan = createFilmPlan({ ...input, durationMinutes: 30, sceneSeconds: 15 });
  assert.deepEqual(plan.acts.map(act => act.id), ["act_1", "act_2", "act_3", "act_4"]);

  plan.scenes.forEach((scene, index) => {
    assert.equal(scene.number, index + 1);
    assert.equal(scene.id, `scene_${String(index + 1).padStart(3, "0")}`);
    assert.ok(plan.acts.some(act => act.id === scene.actId));
    if (index > 0) {
      assert.ok(scene.actId >= plan.scenes[index - 1].actId);
    }
  });
  assert.equal(plan.scenes[0].actId, "act_1");
  assert.equal(plan.scenes.at(-1).actId, "act_4");
});

test("plan defaults are explicit and the production gap is declared", () => {
  const plan = createFilmPlan(input);
  assert.equal(plan.language, "en");
  assert.equal(plan.durationMinutes, 30);
  assert.equal(plan.targetSceneSeconds, 15);
  assert.equal(plan.production.exportFormat, "mp4");
  assert.equal(plan.production.generationStatus, "not_connected");
  assert.equal(plan.production.videoProvider, null);
  assert.ok(plan.limitations.length >= 1);
  assert.deepEqual(plan.scenes[0].dialogue, []);
  assert.deepEqual(plan.scenes[0].characterIds, []);
});

test("characters are normalised, trimmed, and given stable ids", () => {
  const plan = createFilmPlan({
    ...input,
    characters: [
      { name: "  Mara  ", description: "  A keeper.  " },
      { name: "Ivo", description: "A pilot.", visualContinuity: "  Red hair.  " }
    ]
  });
  assert.deepEqual(plan.characters, [
    { id: "char_1", name: "Mara", description: "A keeper.", visualContinuity: "A keeper." },
    { id: "char_2", name: "Ivo", description: "A pilot.", visualContinuity: "Red hair." }
  ]);
});

test("invalid plans are rejected with typed errors", () => {
  assert.throws(() => createFilmPlan(), TypeError);
  assert.throws(() => createFilmPlan({ ...input, title: "" }), TypeError);
  assert.throws(() => createFilmPlan({ ...input, premise: "x".repeat(4001) }), RangeError);
  assert.throws(() => createFilmPlan({ ...input, durationMinutes: 12 }), RangeError);
  assert.throws(() => createFilmPlan({ ...input, sceneSeconds: 3 }), RangeError);
  assert.throws(() => createFilmPlan({ ...input, sceneSeconds: 61 }), RangeError);
  assert.throws(() => createFilmPlan({ ...input, characters: "Mara" }), TypeError);
  assert.throws(
    () => createFilmPlan({ ...input, characters: [{ name: "Mara", description: "x" }, { name: "MARA", description: "y" }] }),
    /Duplicate character name/
  );
});

test("scene prompt repeats character continuity for assigned cast", () => {
  const plan = createFilmPlan(input);
  const scene = {
    ...plan.scenes[0],
    characterIds: ["char_1", "char_2"],
    location: "A cliffside lighthouse",
    action: "Mara lights the lamp.",
    visualPrompt: "Cold blue dawn, 35mm.",
    continuityNotes: "Lantern stays lit."
  };
  const prompt = buildScenePrompt(plan, scene);

  assert.match(prompt, /Film: The Last Lighthouse/);
  assert.match(prompt, /Genre: Drama/);
  assert.match(prompt, /Scene 1 of 120; duration: 15 seconds\./);
  assert.match(prompt, /Mara: A lighthouse keeper with weathered hands\./);
  assert.match(prompt, /Ivo: Cropped red hair, oilskin jacket\./);
  assert.match(prompt, /Location: A cliffside lighthouse/);
  assert.match(prompt, /Action: Mara lights the lamp\./);
  assert.match(prompt, /Visual direction: Cold blue dawn, 35mm\./);
  assert.match(prompt, /Continuity: Lantern stays lit\./);
  assert.match(prompt, /consistent character identity/);
});

test("scene prompt notes when no characters are assigned", () => {
  const plan = createFilmPlan(input);
  const prompt = buildScenePrompt(plan, plan.scenes[0]);
  assert.match(prompt, /No named characters assigned yet\./);
  assert.doesNotMatch(prompt, /Mara:/);
});

test("scene prompt requires a plan and a scene", () => {
  assert.throws(() => buildScenePrompt(null, {}), TypeError);
  assert.throws(() => buildScenePrompt({ characters: [] }, null), TypeError);
});

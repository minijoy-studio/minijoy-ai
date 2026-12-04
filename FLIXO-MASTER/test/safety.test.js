import test from "node:test";
import assert from "node:assert/strict";
import { detectSafetyConcern } from "../src/safety.js";

test("flags a reported gas smell as an emergency", () => {
  const result = detectSafetyConcern("There is a strong gas smell in the kitchen near the stove.");
  assert.equal(result.emergency, true);
  assert.deepEqual(result.reasons, ["gas"]);
  assert.match(result.advisory, /101/);
  assert.match(result.advisory, /Do not attempt the repair yourself/);
});

test("flags Russian-language gas descriptions", () => {
  const result = detectSafetyConcern("В квартире запах газа, плита шипит.");
  assert.equal(result.emergency, true);
  assert.deepEqual(result.reasons, ["gas"]);
});

test("flags sparks and exposed wiring as electrical emergencies", () => {
  const sparks = detectSafetyConcern("The socket sparks every time I plug in the kettle.");
  assert.deepEqual(sparks.reasons, ["electrical"]);

  const exposed = detectSafetyConcern("There is exposed wiring hanging next to the door.");
  assert.deepEqual(exposed.reasons, ["electrical"]);

  const russian = detectSafetyConcern("Розетка искрит и пахнет пластмассой.");
  assert.deepEqual(russian.reasons, ["electrical"]);
});

test("flags flooding when water reaches electrical equipment", () => {
  const result = detectSafetyConcern("Water is flooding the bathroom floor near the socket.");
  assert.equal(result.emergency, true);
  assert.deepEqual(result.reasons, ["flooding-near-electricals"]);
});

test("treats flooding as dangerous for electrical and heating categories", () => {
  const result = detectSafetyConcern("The basement is flooding after the pipe burst.", {
    serviceCategory: "heating-cooling",
  });
  assert.deepEqual(result.reasons, ["flooding-near-electricals"]);
});

test("does not escalate ordinary plumbing work", () => {
  const result = detectSafetyConcern(
    "The kitchen tap drips constantly and the drain is slow.",
    { serviceCategory: "plumbing" },
  );
  assert.deepEqual(result, { emergency: false, reasons: [], advisory: null });
});

test("does not treat a normal gas appliance request as an emergency", () => {
  const result = detectSafetyConcern("The gas stove burner will not light when I turn the knob.");
  assert.equal(result.emergency, false);
});

test("handles a missing description safely", () => {
  assert.deepEqual(detectSafetyConcern(undefined), {
    emergency: false,
    reasons: [],
    advisory: null,
  });
});

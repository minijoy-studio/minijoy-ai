import { createFilmPlan, buildScenePrompt } from "../../../FLIXO/film-pipeline.js";

const OVERRIDE_FIELDS = ["location", "action", "visualPrompt", "continuityNotes"];
const MAX_OVERRIDE_LENGTH = 1000;
const CHARACTER_ID = /^char_\d{1,2}$/;

function validateOverrides(input = {}) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Scene overrides must be a JSON object.");
  }

  const overrides = {};
  for (const field of OVERRIDE_FIELDS) {
    const value = input[field];
    if (value === undefined) continue;
    if (typeof value !== "string") {
      throw new TypeError(`${field} must be a string.`);
    }
    const trimmed = value.trim();
    if (trimmed.length > MAX_OVERRIDE_LENGTH) {
      throw new RangeError(`${field} must be ${MAX_OVERRIDE_LENGTH} characters or fewer.`);
    }
    overrides[field] = trimmed;
  }

  if (input.characterIds !== undefined) {
    const ids = input.characterIds;
    if (!Array.isArray(ids) || ids.length > 20 ||
        ids.some(id => typeof id !== "string" || !CHARACTER_ID.test(id))) {
      throw new TypeError("characterIds must be an array of plan character IDs.");
    }
    overrides.characterIds = [...new Set(ids)];
  }

  return overrides;
}

function assertUniqueCharacterNames(characters) {
  if (!Array.isArray(characters)) return;
  const seen = new Set();
  for (const character of characters) {
    if (typeof character?.name !== "string") continue;
    const name = character.name.trim();
    if (!name) continue;
    const key = name.toLocaleLowerCase();
    if (seen.has(key)) throw new TypeError(`Duplicate character name: ${name}`);
    seen.add(key);
  }
}

export function createStudioPlan(input) {
  assertUniqueCharacterNames(input?.characters);
  return createFilmPlan(input);
}

export function buildStudioScenePrompt(plan, sceneNumber, overridesInput) {
  const scene = plan.scenes.find(item => item.number === sceneNumber);
  if (!scene) return null;

  const overrides = validateOverrides(overridesInput);
  if (overrides.characterIds) {
    const known = new Set(plan.characters.map(character => character.id));
    if (overrides.characterIds.some(id => !known.has(id))) {
      throw new TypeError("characterIds must reference characters in this plan.");
    }
  }

  return buildScenePrompt(plan, { ...scene, ...overrides });
}

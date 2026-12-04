import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  TEAM_IDS,
  TEAM_KEYWORDS,
  TEAM_NAMES,
  routeTask,
  scoreTask
} from "../router.js";

const registry = JSON.parse(
  await readFile(new URL("../agents.json", import.meta.url), "utf8")
);

const DIVISION_CASES = [
  ["Edit the promo video and add subtitles", "video"],
  ["Follow-up with a new client and send a proposal", "sales"],
  ["Design a logo and banner for the brand", "design"],
  ["Post a TikTok caption with hashtags", "social"],
  ["Set up an online store catalog for products", "ecommerce"],
  ["Write an article and documentation for the API", "writing"],
  ["Translate the menu into another language for localization", "translation"],
  ["Create a course lesson to teach beginners", "education"],
  ["Record a podcast voiceover with music", "audio"],
  ["Build a website with analytics automation", "webops"]
];

test("router divisions match the agents.json registry", () => {
  const registryIds = registry.teams.map((team) => team.id);
  assert.deepEqual([...TEAM_IDS], registryIds);
  for (const team of registry.teams) {
    assert.equal(TEAM_NAMES[team.id], team.name);
    assert.ok(Array.isArray(TEAM_KEYWORDS[team.id]));
    assert.ok(TEAM_KEYWORDS[team.id].length > 0);
  }
});

test("routeTask and scoreTask reject non-string and blank tasks", () => {
  for (const bad of [undefined, null, 42, {}, [], ""]) {
    const route = routeTask(bad);
    assert.equal(route.ok, false);
    assert.match(route.error, /non-empty task/i);

    const scored = scoreTask(bad);
    assert.equal(scored.ok, false);
    assert.match(scored.error, /non-empty task/i);
  }
  assert.equal(routeTask("   ").ok, false);
});

for (const [task, expected] of DIVISION_CASES) {
  test(`routeTask maps "${task}" to ${expected}`, () => {
    const result = routeTask(task);
    assert.equal(result.ok, true);
    assert.equal(result.mode, "draft_assignment");
    assert.equal(result.proposedTeam, expected);
    assert.equal(result.proposedTeamName, TEAM_NAMES[expected]);
    assert.equal(result.alternatives[0].team, expected);
    assert.ok(result.alternatives.length <= 3);
    assert.equal(result.requiresHumanApproval, true);
    assert.equal(result.externalActionTaken, false);
  });
}

test("short ASCII keywords require a whole word", () => {
  const result = routeTask("add subtitles to the clip");
  assert.equal(result.proposedTeam, "video");
  assert.equal(result.alternatives.some((entry) => entry.team === "design"), false);
});

test("routeTask matches Russian stems", () => {
  assert.equal(routeTask("Сделай дизайн логотипа").proposedTeam, "design");
});

test("routeTask is case-insensitive", () => {
  assert.equal(routeTask("VIDEO EDIT").proposedTeam, "video");
});

test("routeTask sends unmatched tasks to manual review without an external action", () => {
  const result = routeTask("hello world");
  assert.equal(result.ok, true);
  assert.equal(result.mode, "manual_review");
  assert.equal(result.proposedTeam, "webops");
  assert.deepEqual(result.alternatives, []);
  assert.equal(result.requiresHumanApproval, true);
  assert.equal(result.externalActionTaken, false);
  assert.match(result.reason, /human review/i);
});

test("scoreTask breaks ties by TEAM_IDS declaration order", () => {
  const result = scoreTask("video client");
  assert.equal(result.ok, true);
  assert.equal(result.scores.length, TEAM_IDS.length);
  assert.equal(result.scores[0].team, "video");
  assert.equal(result.scores[1].team, "sales");
  assert.equal(routeTask("video client").proposedTeam, "video");
});

test("scoreTask returns every division with a numeric score", () => {
  const result = scoreTask("Design a logo and banner for the brand");
  assert.equal(result.ok, true);
  for (const entry of result.scores) {
    assert.equal(typeof entry.name, "string");
    assert.equal(Number.isInteger(entry.score), true);
  }
  assert.equal(result.scores[0].team, "design");
});

test("index.html imports the shared router instead of duplicating keywords", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(html.includes('from "./router.js"'));
  assert.ok(html.includes("routeTask(task)"));
  assert.equal(html.includes("const keywords="), false);
  assert.equal(html.includes("const names="), false);
});

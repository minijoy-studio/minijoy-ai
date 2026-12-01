import test from "node:test";
import assert from "node:assert/strict";
import { routeTask } from "../router.js";

test("routeTask rejects non-string and blank task descriptions", () => {
  for (const bad of [undefined, null, 42, {}, [], ""]) {
    const result = routeTask(bad);
    assert.equal(result.ok, false);
    assert.match(result.error, /non-empty task/i);
  }
  assert.equal(routeTask("   ").ok, false);
});

test("routeTask proposes the video team for video work", () => {
  const result = routeTask("Edit the promo video and add subtitles");
  assert.equal(result.ok, true);
  assert.equal(result.mode, "draft_assignment");
  assert.equal(result.proposedTeam, "video");
  assert.equal(result.requiresHumanApproval, true);
  assert.equal(result.externalActionTaken, false);
  assert.match(result.reason, /prototype routing/i);
});

test("routeTask proposes the sales team for client work", () => {
  const result = routeTask("Follow-up with a new client and send a proposal");
  assert.equal(result.proposedTeam, "sales");
  assert.equal(result.externalActionTaken, false);
});

test("routeTask proposes the design team for branding work", () => {
  const result = routeTask("Design a logo and banner ad for the brand");
  assert.equal(result.proposedTeam, "design");
});

test("routeTask proposes the social team for publishing work", () => {
  const result = routeTask("Post a TikTok Shorts caption with hashtags");
  assert.equal(result.proposedTeam, "social");
});

test("routeTask proposes the operations team for finance work", () => {
  const result = routeTask("Review the budget and monthly expense report");
  assert.equal(result.proposedTeam, "operations");
});

test("routeTask matches Russian keywords", () => {
  const result = routeTask("Сделай дизайн логотипа");
  assert.equal(result.proposedTeam, "design");
});

test("routeTask is case-insensitive", () => {
  assert.equal(routeTask("VIDEO EDIT").proposedTeam, "video");
});

test("routeTask sends unmatched tasks to manual review without an external action", () => {
  const result = routeTask("hello world");
  assert.equal(result.ok, true);
  assert.equal(result.mode, "manual_review");
  assert.equal(result.proposedTeam, "operations");
  assert.equal(result.requiresHumanApproval, true);
  assert.match(result.reason, /human review/i);
});

test("routeTask breaks ties by declaration order", () => {
  // "video" and "client" each score once; video is declared first.
  assert.equal(routeTask("video client").proposedTeam, "video");
});

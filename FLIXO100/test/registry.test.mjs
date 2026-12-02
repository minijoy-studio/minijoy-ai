import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const readJson = async (name) =>
  JSON.parse(await readFile(new URL(`../${name}`, import.meta.url), "utf8"));

const agentsDoc = await readJson("agents.json");
const directionsDoc = await readJson("directions-100.json");
const pilotDoc = await readJson("pilot-10-agents.json");

const teamIds = agentsDoc.teams.map((team) => team.id);
const agentIds = new Set(agentsDoc.agents.map((agent) => agent.id));

test("agents.json declares 10 divisions with 100 roles each", () => {
  assert.equal(agentsDoc.teams.length, 10);
  assert.equal(new Set(teamIds).size, 10);

  for (const team of agentsDoc.teams) {
    assert.equal(team.agentCount, 100);
    assert.equal(team.taskFamilies, 10);
    assert.equal(team.marketSegments, 10);
    assert.ok(team.name.trim());
  }

  assert.equal(agentsDoc.agents.length, 1000);
  assert.equal(agentIds.size, 1000);

  const perTeam = Object.fromEntries(teamIds.map((id) => [id, 0]));
  for (const agent of agentsDoc.agents) {
    assert.ok(teamIds.includes(agent.team), `unknown team ${agent.team}`);
    assert.ok(agent.id.startsWith(`${agent.team}-`), `bad id ${agent.id}`);
    assert.ok(agent.role.trim(), `missing role for ${agent.id}`);
    assert.equal(agent.requiresHumanApproval, true);
    assert.ok(Array.isArray(agent.languages) && agent.languages.length > 0);
    for (const language of agent.languages) {
      assert.ok(agentsDoc.defaultLanguages.includes(language), `unsupported ${language}`);
    }
    perTeam[agent.team] += 1;
  }

  for (const team of teamIds) {
    assert.equal(perTeam[team], 100, `${team} role count`);
  }
});

test("directions-100.json references the same divisions and roles", () => {
  assert.equal(directionsDoc.directionCount, 100);
  assert.equal(directionsDoc.agentsPerDirection, 10);
  assert.equal(directionsDoc.totalRoleAssignments, 1000);
  assert.equal(directionsDoc.directions.length, 100);

  assert.deepEqual(
    directionsDoc.divisions.map((division) => division.id),
    teamIds
  );
  assert.deepEqual(
    directionsDoc.divisions.map((division) => division.name),
    agentsDoc.teams.map((team) => team.name)
  );

  const directionIds = new Set();
  const assigned = [];
  const perDivision = Object.fromEntries(teamIds.map((id) => [id, 0]));

  for (const direction of directionsDoc.directions) {
    assert.ok(!directionIds.has(direction.id), `duplicate direction ${direction.id}`);
    directionIds.add(direction.id);
    assert.ok(teamIds.includes(direction.division), `unknown division ${direction.division}`);
    assert.equal(direction.agentCount, 10);
    assert.equal(direction.agentIds.length, 10);
    for (const id of direction.agentIds) {
      assert.ok(agentIds.has(id), `direction ${direction.id} references missing role ${id}`);
      assigned.push(id);
    }
    perDivision[direction.division] += 1;
  }

  assert.equal(directionIds.size, 100);
  assert.equal(assigned.length, 1000);
  assert.equal(new Set(assigned).size, 1000, "each role is assigned exactly once");
  for (const team of teamIds) {
    assert.equal(perDivision[team], 10, `${team} direction count`);
  }
});

test("pilot-10-agents.json keeps the human-approval guardrails", () => {
  assert.equal(pilotDoc.agents.length, 10);
  assert.equal(new Set(pilotDoc.agents.map((agent) => agent.id)).size, 10);

  for (const agent of pilotDoc.agents) {
    assert.ok(teamIds.includes(agent.division), `unknown division ${agent.division}`);
    for (const field of ["id", "name", "customer", "deliverable", "status"]) {
      assert.ok(typeof agent[field] === "string" && agent[field].trim(), `${agent.id} missing ${field}`);
    }
    assert.ok(Array.isArray(agent.workflow) && agent.workflow.length > 0);
  }

  const rules = pilotDoc.operatingRules;
  assert.equal(rules.humanApprovalRequired, true);
  assert.equal(rules.mayContactCustomersAutomatically, false);
  assert.equal(rules.maySpendMoney, false);
  assert.equal(rules.mayPublishWithoutApproval, false);
  assert.equal(rules.mayClaimUnverifiedResults, false);

  assert.ok(Array.isArray(pilotDoc.launchChecklist));
  assert.ok(pilotDoc.launchChecklist.length >= 5);
  for (const item of pilotDoc.launchChecklist) {
    assert.ok(typeof item === "string" && item.trim());
  }
});

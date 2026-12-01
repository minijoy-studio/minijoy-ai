/**
 * Structural guard, not a behavioural one: it inspects the source of
 * FLIXO-BUSINESS/src and fails if a future change introduces a way to reach the
 * outside world that does not pass through ApprovalGate.execute().
 *
 * These checks are deliberately blunt. A new file that talks to the network, a
 * new provider that is not mapped to a gated action kind, or a second call site
 * for the provider table will all fail here.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { ACTION_KINDS } from "../src/action-kinds.js";
import { PROVIDER_NAMES } from "../src/providers.js";

const SRC_DIR = fileURLToPath(new URL("../src/", import.meta.url));
const SOURCES = new Map(
  readdirSync(SRC_DIR)
    .filter((name) => name.endsWith(".js"))
    .sort()
    .map((name) => [name, readFileSync(path.join(SRC_DIR, name), "utf8")]),
);

const countMatches = (text, pattern) => (text.match(pattern) ?? []).length;

const FORBIDDEN_EGRESS = [
  [/\bfetch\s*\(/, "fetch()"],
  [/\bhttps?\.(?:request|get)\s*\(/, "node:http(s) request"],
  [/['"]node:(?:http|https|net|tls|dns|dgram)['"]/, "raw network module import"],
  [/['"](?:axios|node-fetch|undici|got)['"]/, "http client dependency"],
  [/\bchild_process\b/, "child_process"],
  [/\b(?:execSync|execFileSync|spawnSync)\s*\(/, "synchronous process spawn"],
  [/['"]node:fs(?:\/promises)?['"]/, "filesystem module import"],
  [/\beval\s*\(/, "eval()"],
  [/\bnew\s+Function\s*\(/, "new Function()"],
];

test("source contains exactly the expected files", () => {
  assert.deepEqual([...SOURCES.keys()], ["action-kinds.js", "approval-gate.js", "providers.js", "runtime.js"]);
});

test("no source file can reach the network, a process, the filesystem or eval", () => {
  for (const [file, source] of SOURCES) {
    for (const [pattern, label] of FORBIDDEN_EGRESS) {
      assert.equal(countMatches(source, pattern), 0, `${file} must not use ${label}`);
    }
  }
});

test("no source file reads environment variables or secrets", () => {
  for (const [file, source] of SOURCES) {
    assert.equal(countMatches(source, /\bprocess\.env\b/), 0, `${file} must not read process.env`);
    assert.equal(countMatches(source, /\bprocess\.(?:argv|exit)\b/), 0, `${file} must not use process.argv/exit`);
  }
});

test("the provider table is referenced from exactly one file", () => {
  const referencing = [...SOURCES].filter(([, source]) => /#providers\b/.test(source)).map(([file]) => file);
  assert.deepEqual(referencing, ["approval-gate.js"]);
});

test("the provider table is invoked from exactly one call site, inside execute()", () => {
  const source = SOURCES.get("approval-gate.js");
  assert.equal(countMatches(source, /this\.#providers\[/g), 1, "providers must be invoked at a single call site");

  const executeStart = source.indexOf("async execute(");
  assert.ok(executeStart > 0, "execute() must exist");
  const executeEnd = source.indexOf("\n  revoke(", executeStart);
  assert.ok(executeEnd > executeStart, "execute() must be followed by revoke()");

  const invocationIndex = source.indexOf("this.#providers[");
  assert.ok(invocationIndex > executeStart && invocationIndex < executeEnd, "the only provider invocation must sit inside execute()");
});

test("the gate never returns or re-exports the provider table", () => {
  for (const [file, source] of SOURCES) {
    assert.equal(countMatches(source, /return\s+this\.#providers\b/), 0, `${file} must not return the provider table`);
    assert.equal(countMatches(source, /return\s+\{\s*\.\.\.\s*this\b/), 0, `${file} must not spread gate internals`);
  }
});

test("only the composition root imports the provider factory", () => {
  const importers = [...SOURCES]
    .filter(([, source]) => /from\s+["']\.\/providers\.js["']/.test(source))
    .map(([file]) => file);
  assert.deepEqual(importers, ["runtime.js"]);
});

test("the composition root returns the gate alone", () => {
  const source = SOURCES.get("runtime.js");
  assert.equal(countMatches(source, /return\s+\{\s*gate\s*\}/), 1);
  assert.equal(countMatches(source, /\bproviders\s*[,}]/), 0, "runtime must not hand providers back to callers");
});

test("every provider that exists is reachable only through a gated action kind", () => {
  const gatedProviders = new Set(Object.values(ACTION_KINDS).map((spec) => spec.provider));
  for (const name of PROVIDER_NAMES) {
    assert.ok(gatedProviders.has(name), `provider "${name}" has no gated action kind, so it can never be legitimately invoked`);
  }
  assert.deepEqual([...gatedProviders].sort(), [...PROVIDER_NAMES].sort());
});

test("every action kind declares an effect class and requires approval", () => {
  for (const [kind, spec] of Object.entries(ACTION_KINDS)) {
    assert.ok(["money", "external"].includes(spec.effect), `${kind} has no recognised effect class`);
    assert.equal(typeof spec.provider, "string", `${kind} has no provider`);
    assert.equal(typeof spec.amountRequired, "boolean", `${kind} must declare whether it carries an amount`);
  }
});

test("the public surface of src is exactly the reviewed allowlist", () => {
  const EXPORTS = {
    "action-kinds.js": ["ACTION_KINDS", "EXTERNAL", "MONEY", "actionSpec"],
    "approval-gate.js": ["APPROVER_ROLES", "ApprovalGate", "EFFECT_CLASSES", "GateError"],
    "providers.js": ["PROVIDER_NAMES", "createProviders"],
    "runtime.js": ["createBusinessRuntime"],
  };

  for (const [file, source] of SOURCES) {
    const names = new Set();
    for (const match of source.matchAll(/export\s+(?:async\s+)?(?:const|let|class|function)\s+([A-Za-z_$][\w$]*)/g)) {
      names.add(match[1]);
    }
    for (const match of source.matchAll(/export\s*\{([^}]*)\}/g)) {
      for (const part of match[1].split(",")) {
        const name = part.trim().split(/\s+as\s+/).pop().trim();
        if (name) names.add(name);
      }
    }
    assert.deepEqual([...names].sort(), EXPORTS[file], `${file} exports changed; review before adding capability`);
  }
});

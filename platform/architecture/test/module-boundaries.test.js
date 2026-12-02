import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

// Registry from ADR-0001. Paths are relative to the repository root.
const PROJECTS = {
  "MINIJOY API": ["worker.js", "server.js", "index.html", "wrangler.toml", "test/worker.test.js"],
  "MINIJOY Agent Team": ["agents/README.md", "agents/manifest.json", "agents/agent-config.json"],
  "MINIJOY Business Brain": ["MINIJOY/brain.md"],
  "FLIXO AI": ["FLIXO/api.js", "FLIXO/film-pipeline.js", "FLIXO/index.html"],
  "FLIXO MASTER AI": ["FLIXO-MASTER/README.md"],
  "FLIXO 1000 AI CORE": [
    "FLIXO100/brain.js",
    "FLIXO100/director.js",
    "FLIXO100/specialists.js",
    "FLIXO100/router.js",
    "FLIXO100/agents.json",
  ],
  "FLIXO Command Center": [
    "FLIXO100/command-center/worker.js",
    "FLIXO100/command-center/index.html",
    "FLIXO100/command-center/wrangler.toml",
  ],
  "MINIJOY PHONE AI": ["PHONE-AI/index.html", "PHONE-AI/sw.js", "PHONE-AI/android/build.gradle.kts"],
  // Registered by ADR-0004 (2026-12-02). Scaffolding directories that existed
  // without a registry entry, which failed this suite on every main build.
  "FLIXO AI STUDIO": ["FLIXO-STUDIO/README.md"],
  "FLIXO BUSINESS AI": ["FLIXO-BUSINESS/README.md"],
  "FLIXO AI LOCALIZE": ["FLIXO-LOCALIZE/README.md"],
  "FLIXO GROUP Management": [
    "flixo-group/README.md",
    "flixo-group/MONOREPO.md",
    "flixo-group/projects.json",
    "flixo-group/agents.json",
    "flixo-group/specialists.json",
    "flixo-group/deployments.json",
    "flixo-group/manage.py",
  ],
};

const CORE_FILES = ["FLIXO100/brain.js", "FLIXO100/director.js", "FLIXO100/specialists.js", "FLIXO100/router.js"];

async function exists(relativePath) {
  try {
    await stat(join(ROOT, relativePath));
    return true;
  } catch {
    return false;
  }
}

async function collectJs(dir, acc = []) {
  for (const entry of await readdir(join(ROOT, dir), { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const relative = `${dir}/${entry.name}`;
    if (entry.isDirectory()) await collectJs(relative, acc);
    else if (entry.name.endsWith(".js")) acc.push(relative);
  }
  return acc;
}

function importSpecifiers(source) {
  const found = [];
  for (const pattern of [/from\s*["']([^"']+)["']/g, /import\s*\(\s*["']([^"']+)["']\s*\)/g]) {
    for (const match of source.matchAll(pattern)) found.push(match[1]);
  }
  return found;
}

const PROJECT_DIRS = [
  "agents", "MINIJOY", "FLIXO", "FLIXO-MASTER", "FLIXO100", "PHONE-AI",
  "FLIXO-STUDIO", "FLIXO-BUSINESS", "FLIXO-LOCALIZE", "flixo-group",
];
const projectJs = [
  "worker.js",
  "server.js",
  ...(await Promise.all(PROJECT_DIRS.map(dir => collectJs(dir)))).flat(),
];

test("every documented project path exists", async () => {
  for (const [project, paths] of Object.entries(PROJECTS)) {
    for (const path of paths) {
      assert.ok(await exists(path), `${project}: documented path "${path}" is missing`);
    }
  }
});

test("every top-level project directory is registered", async () => {
  const ignored = new Set(["node_modules", "platform", "test"]);
  // Dot-directories are never projects: they hold VCS data (.git), workflow
  // config (.github), and untracked local tooling (.agent_tmp, .venv, .idea).
  // Including them made this test fail or pass depending on the working tree.
  const directories = (await readdir(ROOT, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && !entry.name.startsWith(".") && !ignored.has(entry.name))
    .map(entry => entry.name);

  for (const directory of directories) {
    const registered = Object.values(PROJECTS)
      .flat()
      .some(path => path === directory || path.startsWith(`${directory}/`));
    assert.ok(registered, `top-level directory "${directory}" has no ADR-0001 registry entry`);
  }
});

test("FLIXO CORE never imports Command Center (ADR-0002)", async () => {
  for (const file of CORE_FILES) {
    const source = await readFile(join(ROOT, file), "utf8");
    for (const specifier of importSpecifiers(source)) {
      assert.ok(!specifier.includes("command-center"), `${file} must not import ${specifier}`);
    }
  }
});

test("Command Center is the only consumer of FLIXO CORE (ADR-0002)", async () => {
  const source = await readFile(join(ROOT, "FLIXO100/command-center/worker.js"), "utf8");
  const specifiers = importSpecifiers(source);
  assert.ok(specifiers.includes("../director.js"), "Command Center should import ../director.js");

  for (const file of projectJs) {
    if (file === "FLIXO100/command-center/worker.js") continue;
    const source = await readFile(join(ROOT, file), "utf8");
    for (const specifier of importSpecifiers(source)) {
      assert.ok(!specifier.includes("director.js"), `${file} imports CORE outside the documented edge`);
    }
  }
});

test("FLIXO CORE stays free of Node built-ins so wrangler can bundle it (ADR-0002)", async () => {
  for (const file of CORE_FILES) {
    const source = await readFile(join(ROOT, file), "utf8");
    for (const specifier of importSpecifiers(source)) {
      assert.ok(!specifier.startsWith("node:"), `${file} must not import ${specifier}`);
    }
  }
});

test("MINIJOY and FLIXO projects do not import each other (ADR-0001)", async () => {
  for (const file of projectJs) {
    const source = await readFile(join(ROOT, file), "utf8");
    const isMinijoy = !file.startsWith("FLIXO");
    for (const specifier of importSpecifiers(source)) {
      if (isMinijoy) {
        assert.ok(!specifier.includes("FLIXO"), `${file} must not import FLIXO code (${specifier})`);
      } else {
        assert.ok(!specifier.includes("PHONE-AI"), `${file} must not import PHONE-AI code (${specifier})`);
        assert.ok(!/\.\.\/(worker|server)\.js/.test(specifier), `${file} must not import MINIJOY API (${specifier})`);
      }
    }
  }
});

test("no project imports platform/architecture (ADR-0001)", async () => {
  for (const file of projectJs) {
    const source = await readFile(join(ROOT, file), "utf8");
    for (const specifier of importSpecifiers(source)) {
      assert.ok(!specifier.includes("platform/"), `${file} must not import ${specifier}`);
    }
  }
});

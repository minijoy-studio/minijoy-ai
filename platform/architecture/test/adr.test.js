import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";

const ADR_DIR = new URL("../adr/", import.meta.url);
const README = new URL("../README.md", import.meta.url);
const REQUIRED_SECTIONS = ["- **Status:**", "## Context", "## Decision", "## Consequences"];

const adrFiles = (await readdir(ADR_DIR))
  .filter(name => name.endsWith(".md"))
  .sort();

test("ADRs are numbered uniquely and consecutively", () => {
  assert.ok(adrFiles.length >= 3, `expected at least 3 ADRs, found ${adrFiles.length}`);
  const numbers = adrFiles.map(name => Number(name.slice(0, 4)));
  numbers.forEach((number, index) => assert.equal(number, index + 1));
});

test("every ADR has status, context, decision and consequences", async () => {
  for (const name of adrFiles) {
    const text = await readFile(new URL(name, ADR_DIR), "utf8");
    assert.match(text, /^# ADR-\d{4} — .+/m, `${name} needs a titled heading`);
    for (const section of REQUIRED_SECTIONS) {
      assert.ok(text.includes(section), `${name} is missing "${section}"`);
    }
  }
});

test("every ADR is linked from the architecture index", async () => {
  const readme = await readFile(README, "utf8");
  for (const name of adrFiles) {
    assert.ok(readme.includes(`adr/${name}`), `README.md does not link adr/${name}`);
  }
});

test("ADRs name a layer or contract they constrain", async () => {
  for (const name of adrFiles) {
    const text = await readFile(new URL(name, ADR_DIR), "utf8");
    assert.match(text, /L[0-3]|envelope|import/, `${name} should state a concrete rule`);
  }
});

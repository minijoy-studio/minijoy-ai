import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFileStore, createMemoryStore, StoreError } from "../src/store.js";

function record(id, overrides = {}) {
  return { id, status: "submitted", createdAt: "2026-12-01T09:00:00.000Z", ...overrides };
}

function withTempStorePath(run) {
  const dir = mkdtempSync(join(tmpdir(), "flixo-store-"));
  try {
    return run({ dir, filePath: join(dir, "nested", "service-requests.json") });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("memory store saves, reads, lists, and clears records", () => {
  const store = createMemoryStore();
  assert.equal(store.get("missing"), null);

  store.save(record("a"));
  store.save(record("b"));
  assert.equal(store.get("a").id, "a");
  assert.deepEqual(store.all().map((item) => item.id), ["a", "b"]);

  store.clear();
  assert.deepEqual(store.all(), []);
});

test("file store creates missing directories and survives a restart", () => {
  withTempStorePath(({ filePath }) => {
    const first = createFileStore({ filePath });
    first.save(record("a", { description: "Kitchen sink leaks under the pipe." }));

    const reopened = createFileStore({ filePath });
    const restored = reopened.get("a");
    assert.equal(restored.description, "Kitchen sink leaks under the pipe.");
    assert.deepEqual(reopened.all().map((item) => item.id), ["a"]);
  });
});

test("file store overwrites records and leaves no temporary files", () => {
  withTempStorePath(({ dir, filePath }) => {
    const store = createFileStore({ filePath });
    store.save(record("a", { status: "submitted" }));
    store.save(record("a", { status: "cancelled" }));

    assert.equal(store.get("a").status, "cancelled");
    const files = readdirSync(join(dir, "nested"));
    assert.deepEqual(files, ["service-requests.json"]);

    const onDisk = JSON.parse(readFileSync(filePath, "utf8"));
    assert.equal(onDisk.version, 1);
    assert.equal(onDisk.records.length, 1);
  });
});

test("file store writes owner-only permissions", () => {
  withTempStorePath(({ filePath }) => {
    createFileStore({ filePath }).save(record("a"));
    const mode = statSync(filePath).mode & 0o777;
    assert.equal(mode, 0o600, `expected 0600, got ${mode.toString(8)}`);
  });
});

test("file store clear persists an empty record list", () => {
  withTempStorePath(({ filePath }) => {
    const store = createFileStore({ filePath });
    store.save(record("a"));
    store.clear();

    assert.deepEqual(createFileStore({ filePath }).all(), []);
  });
});

test("file store fails fast on a corrupt file", () => {
  withTempStorePath(({ dir, filePath }) => {
    createFileStore({ filePath }).save(record("a"));
    writeFileSync(filePath, "{ not json", "utf8");

    assert.throws(
      () => createFileStore({ filePath }),
      (error) => error instanceof StoreError && /not valid JSON/.test(error.message),
    );
    assert.ok(dir);
  });
});

test("file store rejects unsupported format versions and malformed shapes", () => {
  withTempStorePath(({ filePath }) => {
    createFileStore({ filePath }).save(record("seed"));

    writeFileSync(filePath, JSON.stringify({ version: 99, records: [] }), "utf8");
    assert.throws(
      () => createFileStore({ filePath }),
      (error) => error instanceof StoreError && /unsupported format version/.test(error.message),
    );

    writeFileSync(filePath, JSON.stringify({ version: 1, records: "nope" }), "utf8");
    assert.throws(
      () => createFileStore({ filePath }),
      (error) => error instanceof StoreError && /records array/.test(error.message),
    );

    writeFileSync(filePath, JSON.stringify({ version: 1, records: [{ status: "submitted" }] }), "utf8");
    assert.throws(
      () => createFileStore({ filePath }),
      (error) => error instanceof StoreError && /without an id/.test(error.message),
    );
  });
});

test("file store requires a file path", () => {
  assert.throws(() => createFileStore({}), (error) => error instanceof StoreError);
  assert.throws(() => createFileStore({ filePath: "" }), (error) => error instanceof StoreError);
});

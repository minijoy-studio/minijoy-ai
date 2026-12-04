import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

const FILE_FORMAT_VERSION = 1;

export class StoreError extends Error {
  constructor(message) {
    super(message);
    this.name = "StoreError";
  }
}

/**
 * Minimal in-memory repository. Production deployments replace it with a
 * database-backed store that implements the same save/get/all interface.
 */
export function createMemoryStore() {
  const records = new Map();
  return {
    save(record) {
      records.set(record.id, record);
      return record;
    },
    get(id) {
      return records.get(id) ?? null;
    },
    all() {
      return [...records.values()];
    },
    clear() {
      records.clear();
    },
  };
}

function writeAtomically(filePath, payload) {
  mkdirSync(dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  const descriptor = openSync(temporaryPath, "w", 0o600);
  try {
    writeFileSync(descriptor, payload, "utf8");
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  renameSync(temporaryPath, filePath);
}

function loadRecords(filePath) {
  if (!existsSync(filePath)) return [];

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new StoreError(`Store file ${filePath} is not valid JSON: ${error.message}`);
  }
  if (parsed === null || typeof parsed !== "object" || !Array.isArray(parsed.records)) {
    throw new StoreError(`Store file ${filePath} does not contain a records array`);
  }
  if (parsed.version !== FILE_FORMAT_VERSION) {
    throw new StoreError(
      `Store file ${filePath} uses unsupported format version ${parsed.version}`,
    );
  }
  return parsed.records;
}

/**
 * Single-process durable store: keeps records in memory and rewrites the JSON
 * file atomically on every save. Suitable for the pilot; replace with a
 * database store before running more than one instance.
 */
export function createFileStore({ filePath }) {
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw new StoreError("createFileStore requires a filePath");
  }
  const records = new Map();
  for (const record of loadRecords(filePath)) {
    if (!record || typeof record.id !== "string") {
      throw new StoreError(`Store file ${filePath} contains a record without an id`);
    }
    records.set(record.id, record);
  }

  const persist = () => {
    writeAtomically(
      filePath,
      `${JSON.stringify({ version: FILE_FORMAT_VERSION, records: [...records.values()] })}\n`,
    );
  };

  return {
    save(record) {
      records.set(record.id, record);
      persist();
      return record;
    },
    get(id) {
      return records.get(id) ?? null;
    },
    all() {
      return [...records.values()];
    },
    clear() {
      records.clear();
      persist();
    },
  };
}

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

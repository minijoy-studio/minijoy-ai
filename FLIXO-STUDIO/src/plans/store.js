import { randomUUID } from "node:crypto";

export function createPlanStore({ max = 200, ttlMs = 60 * 60 * 1000, now = Date.now } = {}) {
  const limit = Math.max(1, max);
  const records = new Map();

  function purgeExpired() {
    const cutoff = now() - ttlMs;
    for (const [id, record] of records) {
      if (record.createdAt <= cutoff) records.delete(id);
    }
  }

  return {
    save(plan) {
      purgeExpired();
      while (records.size >= limit) {
        records.delete(records.keys().next().value);
      }
      const record = { id: `plan_${randomUUID()}`, createdAt: now(), plan };
      records.set(record.id, record);
      return record;
    },

    get(id) {
      const record = records.get(id);
      if (!record) return null;
      if (record.createdAt <= now() - ttlMs) {
        records.delete(id);
        return null;
      }
      return record;
    },

    get size() {
      return records.size;
    }
  };
}

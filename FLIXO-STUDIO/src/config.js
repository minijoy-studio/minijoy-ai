function positiveInt(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export const config = Object.freeze({
  host: process.env.HOST || "127.0.0.1",
  port: positiveInt(process.env.PORT, 3100),
  maxBodyBytes: positiveInt(process.env.MAX_BODY_BYTES, 64 * 1024),
  maxPlans: positiveInt(process.env.MAX_PLANS, 200),
  planTtlMs: positiveInt(process.env.PLAN_TTL_MS, 60 * 60 * 1000)
});

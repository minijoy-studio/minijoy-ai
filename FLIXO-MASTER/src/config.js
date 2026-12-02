import { resolve } from "node:path";

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

export const DEFAULT_PORT = 3000;
export const DEFAULT_RATE_LIMIT = 30;
export const DEFAULT_RATE_WINDOW_MS = 60_000;
export const DEFAULT_DATA_FILE = "data/service-requests.json";

function readInteger(name, raw, { min, max, fallback }) {
  if (raw === undefined || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    throw new ConfigError(`${name} must be a whole number, got "${raw}".`);
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be between ${min} and ${max}, got ${value}.`);
  }
  return value;
}

function readBoolean(name, raw, fallback) {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = raw.trim().toLowerCase();
  if (["true", "1", "yes"].includes(value)) return true;
  if (["false", "0", "no"].includes(value)) return false;
  throw new ConfigError(`${name} must be true or false, got "${raw}".`);
}

function readOrigins(raw) {
  if (raw === undefined || raw.trim() === "") return [];
  return raw
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map((origin) => {
      if (origin === "*") {
        throw new ConfigError("FLIXO_ALLOWED_ORIGINS must list explicit origins, not a wildcard.");
      }
      let parsed;
      try {
        parsed = new URL(origin);
      } catch {
        throw new ConfigError(`FLIXO_ALLOWED_ORIGINS contains an invalid origin: ${origin}`);
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new ConfigError(`FLIXO_ALLOWED_ORIGINS must use http or https: ${origin}`);
      }
      if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
        throw new ConfigError(`FLIXO_ALLOWED_ORIGINS entries must be bare origins: ${origin}`);
      }
      return parsed.origin;
    });
}

function readStore(env, cwd) {
  const type = (env.FLIXO_STORE ?? "file").trim().toLowerCase();
  if (type === "memory") return { type: "memory" };
  if (type !== "file") {
    throw new ConfigError(`FLIXO_STORE must be "file" or "memory", got "${env.FLIXO_STORE}".`);
  }
  const filePath = (env.FLIXO_DATA_FILE ?? "").trim() || DEFAULT_DATA_FILE;
  return { type: "file", filePath: resolve(cwd, filePath) };
}

/**
 * Reads and validates process configuration. Throws ConfigError so startup
 * fails fast instead of running with a silently broken setting.
 */
export function loadConfig(env = process.env, { cwd = process.cwd() } = {}) {
  return {
    port: readInteger("PORT", env.PORT, { min: 1, max: 65_535, fallback: DEFAULT_PORT }),
    rateLimit: readInteger("FLIXO_RATE_LIMIT", env.FLIXO_RATE_LIMIT, {
      min: 1,
      max: 100_000,
      fallback: DEFAULT_RATE_LIMIT,
    }),
    rateWindowMs: readInteger("FLIXO_RATE_WINDOW_MS", env.FLIXO_RATE_WINDOW_MS, {
      min: 1_000,
      max: 86_400_000,
      fallback: DEFAULT_RATE_WINDOW_MS,
    }),
    trustProxy: readBoolean("FLIXO_TRUST_PROXY", env.FLIXO_TRUST_PROXY, false),
    allowedOrigins: readOrigins(env.FLIXO_ALLOWED_ORIGINS),
    store: readStore(env, cwd),
  };
}

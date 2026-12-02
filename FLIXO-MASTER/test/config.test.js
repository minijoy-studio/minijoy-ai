import test from "node:test";
import assert from "node:assert/strict";
import { ConfigError, DEFAULT_DATA_FILE, loadConfig } from "../src/config.js";

const CWD = "/srv/flixo";

function configWith(env) {
  return loadConfig(env, { cwd: CWD });
}

test("defaults are safe for local development", () => {
  assert.deepEqual(configWith({}), {
    port: 3000,
    rateLimit: 30,
    rateWindowMs: 60_000,
    trustProxy: false,
    allowedOrigins: [],
    store: { type: "file", filePath: `/srv/flixo/${DEFAULT_DATA_FILE}` },
  });
});

test("valid overrides are parsed", () => {
  const config = configWith({
    PORT: "8080",
    FLIXO_RATE_LIMIT: "120",
    FLIXO_RATE_WINDOW_MS: "30000",
    FLIXO_TRUST_PROXY: "true",
    FLIXO_ALLOWED_ORIGINS: "https://app.flixo.kg, http://localhost:5173/",
    FLIXO_STORE: "memory",
  });
  assert.equal(config.port, 8080);
  assert.equal(config.rateLimit, 120);
  assert.equal(config.rateWindowMs, 30_000);
  assert.equal(config.trustProxy, true);
  assert.deepEqual(config.allowedOrigins, ["https://app.flixo.kg", "http://localhost:5173"]);
  assert.deepEqual(config.store, { type: "memory" });
});

test("invalid numeric settings fail fast", () => {
  for (const [env, pattern] of [
    [{ PORT: "abc" }, /PORT must be a whole number/],
    [{ PORT: "0" }, /PORT must be between/],
    [{ PORT: "70000" }, /PORT must be between/],
    [{ FLIXO_RATE_LIMIT: "-1" }, /FLIXO_RATE_LIMIT must be a whole number/],
    [{ FLIXO_RATE_WINDOW_MS: "10" }, /FLIXO_RATE_WINDOW_MS must be between/],
    [{ FLIXO_TRUST_PROXY: "maybe" }, /FLIXO_TRUST_PROXY must be true or false/],
    [{ FLIXO_STORE: "postgres" }, /FLIXO_STORE must be "file" or "memory"/],
  ]) {
    assert.throws(
      () => configWith(env),
      (error) => error instanceof ConfigError && pattern.test(error.message),
      JSON.stringify(env),
    );
  }
});

test("wildcard and malformed CORS origins are rejected", () => {
  assert.throws(
    () => configWith({ FLIXO_ALLOWED_ORIGINS: "*" }),
    (error) => error instanceof ConfigError && /wildcard/.test(error.message),
  );
  assert.throws(
    () => configWith({ FLIXO_ALLOWED_ORIGINS: "app.flixo.kg" }),
    (error) => error instanceof ConfigError && /invalid origin/.test(error.message),
  );
  assert.throws(
    () => configWith({ FLIXO_ALLOWED_ORIGINS: "ftp://app.flixo.kg" }),
    (error) => error instanceof ConfigError && /http or https/.test(error.message),
  );
  assert.throws(
    () => configWith({ FLIXO_ALLOWED_ORIGINS: "https://app.flixo.kg/path" }),
    (error) => error instanceof ConfigError && /bare origins/.test(error.message),
  );
});

test("custom data files are resolved against the working directory", () => {
  assert.deepEqual(configWith({ FLIXO_DATA_FILE: "var/requests.json" }).store, {
    type: "file",
    filePath: "/srv/flixo/var/requests.json",
  });
});

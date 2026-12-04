import { ConfigError, loadConfig } from "./config.js";
import { createIntakeServer, createRateLimiter, SERVICE_VERSION } from "./http.js";
import { ServiceRequestService } from "./service.js";
import { createFileStore, createMemoryStore, StoreError } from "./store.js";

const SHUTDOWN_GRACE_MS = 10_000;

function createStore(storeConfig) {
  if (storeConfig.type === "memory") return createMemoryStore();
  return createFileStore({ filePath: storeConfig.filePath });
}

function start() {
  const config = loadConfig();
  const store = createStore(config.store);

  const server = createIntakeServer({
    service: new ServiceRequestService({ store }),
    rateLimiter: createRateLimiter({ limit: config.rateLimit, windowMs: config.rateWindowMs }),
    allowedOrigins: config.allowedOrigins,
    trustProxy: config.trustProxy,
  });

  server.listen(config.port, "0.0.0.0", () => {
    const storage = config.store.type === "file" ? config.store.filePath : "in-memory";
    console.log(
      `FLIXO MASTER intake API v${SERVICE_VERSION} listening on port ${config.port} (storage: ${storage})`,
    );
  });

  const shutdown = (signal) => {
    console.log(`Received ${signal}, shutting down`);
    server.closeIdleConnections();
    const forceExit = setTimeout(() => process.exit(1), SHUTDOWN_GRACE_MS);
    forceExit.unref();
    server.close(() => {
      clearTimeout(forceExit);
      process.exit(0);
    });
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => shutdown(signal));
  }
}

try {
  start();
} catch (error) {
  if (error instanceof ConfigError || error instanceof StoreError) {
    console.error(`Startup failed: ${error.message}`);
    process.exit(1);
  }
  throw error;
}

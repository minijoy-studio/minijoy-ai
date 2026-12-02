import { config } from "./config.js";
import { createStudioServer } from "./app.js";
import { createPlanStore } from "./plans/store.js";

let server;
try {
  const store = createPlanStore({ max: config.maxPlans, ttlMs: config.planTtlMs });
  server = createStudioServer({ store, config });
} catch (error) {
  console.error(`[flixo-studio] ${error.message}`);
  process.exit(1);
}

server.on("error", error => {
  console.error(`[flixo-studio] server error: ${error.message}`);
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  console.log(`FLIXO AI Studio listening on http://${config.host}:${config.port}`);
  if (!config.apiToken) {
    console.warn("[flixo-studio] STUDIO_API_TOKEN is not set; API is loopback-only.");
  }
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    const force = setTimeout(() => process.exit(1), 5_000);
    force.unref();
    server.close(() => process.exit(0));
  });
}

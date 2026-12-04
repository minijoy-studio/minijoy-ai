import { config } from "./config.js";
import { createStudioServer } from "./app.js";
import { createPlanStore } from "./plans/store.js";

const store = createPlanStore({ max: config.maxPlans, ttlMs: config.planTtlMs });
const server = createStudioServer({ store, config });

server.listen(config.port, config.host, () => {
  console.log(`FLIXO AI Studio listening on http://${config.host}:${config.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}

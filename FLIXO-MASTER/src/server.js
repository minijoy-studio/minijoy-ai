import { createIntakeServer, createRateLimiter, SERVICE_VERSION } from "./http.js";
import { ServiceRequestService } from "./service.js";

const port = Number(process.env.PORT ?? 3000);
const allowedOrigins = (process.env.FLIXO_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const rateLimit = Number(process.env.FLIXO_RATE_LIMIT ?? 30);

const server = createIntakeServer({
  service: new ServiceRequestService(),
  rateLimiter: createRateLimiter({ limit: rateLimit }),
  allowedOrigins,
  trustProxy: process.env.FLIXO_TRUST_PROXY === "true",
});

server.listen(port, "0.0.0.0", () => {
  console.log(`FLIXO MASTER intake API v${SERVICE_VERSION} listening on port ${port}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}

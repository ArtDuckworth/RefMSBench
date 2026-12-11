import http from "node:http";
import { createAdminServer } from "./admin.js";
import { createPublicServer } from "./public.js";
import { loadJwks } from "./jwt.js";
import { logJson } from "./otel.js";

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`missing required environment variable ${name}`);
    process.exit(1);
  }
  return value;
}

export { createAdminServer } from "./admin.js";
export { createPublicServer } from "./public.js";

async function main() {
  const serviceName = requireEnv("SERVICE_NAME");
  const adminPort = requireEnv("ADMIN_PORT");
  const httpPort = requireEnv("HTTP_PORT");
  await loadJwks();
  createAdminServer(serviceName).listen(Number(adminPort));
  createPublicServer(serviceName).listen(Number(httpPort));
  logJson({ message: `listening on ${httpPort}/${adminPort}`, operation: "startup" });
}

if (import.meta.main) {
  main();
}

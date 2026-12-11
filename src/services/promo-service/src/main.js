import { createAdminServer, createPublicServer } from "./http.js";

export { createAdminServer, createPublicServer };

function requireEnv(name) {
  const v = process.env[name];
  if (!v) {
    console.error(`missing required environment variable ${name}`);
    process.exit(1);
  }
  return v;
}

if (import.meta.main) {
  const serviceName = requireEnv("SERVICE_NAME");
  const adminPort = requireEnv("ADMIN_PORT");
  const httpPort = requireEnv("HTTP_PORT");
  createAdminServer(serviceName).listen(Number(adminPort));
  createPublicServer().listen(Number(httpPort));
}

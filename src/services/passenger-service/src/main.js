import mysql from "mysql2/promise";
import { mysqlStore } from "./store.js";
import { createAdminServer, createPublicServer } from "./http.js";

export { createAdminServer, createPublicServer } from "./http.js";
export { memoryStore } from "./store.js";

function requireEnv(name) {
  const v = process.env[name];
  if (!v) {
    console.error(`missing required environment variable ${name}`);
    process.exit(1);
  }
  return v;
}

async function main() {
  const serviceName = requireEnv("SERVICE_NAME");
  const adminPort = requireEnv("ADMIN_PORT");
  const httpPort = requireEnv("HTTP_PORT");
  const databaseUrl = requireEnv("DATABASE_URL");
  const pool = mysql.createPool(databaseUrl);
  const store = mysqlStore(pool);
  createAdminServer(serviceName, async () => {
    await pool.query("SELECT 1");
    return true;
  }).listen(Number(adminPort));
  createPublicServer(store).listen(Number(httpPort));
}

if (import.meta.main) {
  main();
}

import pg from "pg";
import amqplib from "amqplib";
import { createAdminServer } from "./http.js";
import { createPublicServer } from "./public.js";
import { consumeConfirm } from "./confirm.js";
import { fareClient } from "./fare.js";
import { startAuthorizationOutbox } from "./outbox.js";

export { createAdminServer } from "./http.js";
export { createPublicServer } from "./public.js";
export { confirmAuthorization, consumeConfirm } from "./confirm.js";

function requireEnv(name) {
  const v = process.env[name];
  if (!v) {
    console.error(`missing required environment variable ${name}`);
    process.exit(1);
  }
  return v;
}

async function main() {
  requireEnv("AMQP_URL");
  requireEnv("FARE_SERVICE_GRPC_ADDRESS");
  const serviceName = requireEnv("SERVICE_NAME");
  const adminPort = requireEnv("ADMIN_PORT");
  const httpPort = requireEnv("HTTP_PORT");
  const pool = new pg.Pool({ connectionString: requireEnv("DATABASE_URL") });
  const fareGrpc = fareClient();
  let channel = null;
  const exchange = process.env.AMQP_EXCHANGE || "refmsbench.topic";
  if (process.env.AMQP_URL) {
    const conn = await amqplib.connect(process.env.AMQP_URL);
    channel = await conn.createConfirmChannel();
    await channel.assertExchange(exchange, "topic", { durable: true });
    await consumeConfirm({ pool, channel, exchange });
    startAuthorizationOutbox(pool, channel);
  }
  createAdminServer(serviceName, async () => {
    await pool.query("SELECT 1");
    if (process.env.AMQP_URL) {
      if (!channel || channel.connection?.closing) return false;
    }
    return true;
  }).listen(Number(adminPort));
  createPublicServer({ pool, grpc: fareGrpc, channel, exchange }).listen(Number(httpPort));
}

if (import.meta.main) {
  main();
}

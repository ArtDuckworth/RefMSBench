import { createAdminServer, createPublicServer } from "./http.js";
import { consume } from "./consume.js";
import { assertOfferRates, OFFER_MODE_SIMULATED } from "./offers.js";

export { createAdminServer, createPublicServer } from "./http.js";
export {
  isClientOfferMode,
  resetNotificationState,
  seedOpenOffer,
  rememberNotification,
  simulateOffer,
  assertOfferRates,
} from "./offers.js";

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`missing required environment variable ${name}`);
    process.exit(1);
  }
  return value;
}

async function main() {
  requireEnv("AMQP_URL");
  requireEnv("MONGODB_URL");
  const serviceName = requireEnv("SERVICE_NAME");
  const adminPort = requireEnv("ADMIN_PORT");
  const httpPort = process.env.HTTP_PORT;
  let ping = async () => false;
  createAdminServer(serviceName, () => ping()).listen(Number(adminPort));
  try {
    assertOfferRates();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  const rates = {
    accept: process.env.OFFER_ACCEPT_RATE || 1,
    decline: process.env.OFFER_DECLINE_RATE || 0,
    timeout: process.env.OFFER_TIMEOUT_RATE || 0,
  };
  console.log(
    `${serviceName} offer rates accept=${rates.accept} decline=${rates.decline} timeout=${rates.timeout} seed=${process.env.SIMULATION_SEED || process.env.SCENARIO_SEED || ""} mode=${process.env.OFFER_MODE || OFFER_MODE_SIMULATED}`
  );
  const consumed = await consume();
  if (consumed?.ready) ping = consumed.ready;
  if (httpPort) createPublicServer().listen(Number(httpPort));
}

if (import.meta.main) {
  main();
}

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BUNDLED = fileURLToPath(new URL("./provider-v1.json", import.meta.url));
const AUTHORIZE_REJECTED = "rejected";
const CONFIRM_FAILED = "failed";

let cached = null;
let cachedKey = "";

export function resetProviderFixture() {
  cached = null;
  cachedKey = "";
}

export function providerAuthorize(authorizationId, env = process.env) {
  return stagedOutcome(authorizationId, "authorize", env) || "authorized";
}

export function providerConfirm(authorizationId, env = process.env) {
  return stagedOutcome(authorizationId, "confirm", env) || "confirmed";
}

export function authorizeRejected(authorizationId, env = process.env) {
  return providerAuthorize(authorizationId, env) === AUTHORIZE_REJECTED;
}

export function confirmFailed(authorizationId, env = process.env) {
  return providerConfirm(authorizationId, env) === CONFIRM_FAILED;
}

function stagedOutcome(authorizationId, stage, env) {
  const fixture = loadFixture(env);
  const seed = env.SCENARIO_SEED || env.SIMULATION_SEED || "";
  return fixture.seeds?.[seed]?.[stage]?.[authorizationId] || fixture[stage]?.[authorizationId] || defaultFor(fixture, stage);
}

function defaultFor(fixture, stage) {
  if (stage === "authorize") return fixture.defaultAuthorize || "authorized";
  return fixture.defaultConfirm || "confirmed";
}

function loadFixture(env) {
  if (env.PAYMENT_PROVIDER_JSON) {
    const key = `json:${env.PAYMENT_PROVIDER_JSON}`;
    if (cachedKey === key) return cached;
    cached = JSON.parse(env.PAYMENT_PROVIDER_JSON);
    cachedKey = key;
    return cached;
  }
  const path = env.PAYMENT_PROVIDER_FIXTURE || BUNDLED;
  if (cachedKey === path && cached) return cached;
  cached = JSON.parse(readFileSync(path, "utf8"));
  cachedKey = path;
  return cached;
}

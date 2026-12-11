import { scenarioCatalog } from "./scenarios.mjs";
import { CEILING_FACTOR } from "../../../src/workloads/k6/live-sizing.mjs";
const ROSTER_MAX = 20000;
const SEED_RE = /^\d{1,8}$/;

export function allowedEnv(src) {
  const out = { WIPE: "0", QUICK: src.quick === false ? "0" : "1" };
  if (src.topology === "v2" || src.TOPOLOGY === "v2") {
    out.TOPOLOGY = "v2";
    out.TOPOLOGY_VERSION = "v2";
  } else {
    out.TOPOLOGY = "v1";
    out.TOPOLOGY_VERSION = "v1";
  }
  if (src.quick === true || src.QUICK === "1" || src.QUICK === 1) {
    out.QUICK = "1";
  }
  if (typeof src.ID === "string" && scenarioCatalog[out.TOPOLOGY].some(row => row.id === src.ID)) {
    out.ID = src.ID;
  }
  if (typeof src.SEED === "string" && SEED_RE.test(src.SEED)) {
    out.SEED = src.SEED;
  }
  if (src.liveMix === true) {
    out.OFFER_ACCEPT_RATE = "0.8";
    out.OFFER_DECLINE_RATE = "0.1";
    out.OFFER_TIMEOUT_RATE = "0.1";
  }
  for (const [key, value] of Object.entries(LIVE_ENV_NUMBERS)) {
    if (src[key] !== undefined && src[key] !== null && src[key] !== "") {
      const n = Number(src[key]);
      if (Number.isFinite(n) && n >= value.min && n <= value.max) {
        out[key] = String(n);
      }
    }
  }
  return out;
}

// Live-traffic knobs the panel may set. Bounded here rather than trusted from
// the browser, since these end up on a spawned command line.
const LIVE_ENV_NUMBERS = {
  LIVE_RATE: { min: 0.1, max: 500 },
  LIVE_TIME_SCALE: { min: 0.01, max: 1 },
  LIVE_RIDERS: { min: 1, max: ROSTER_MAX },
  LIVE_DRIVERS: { min: 1, max: ROSTER_MAX },
  LIVE_MAX_RIDERS: { min: 1, max: ROSTER_MAX },
  LIVE_MAX_DRIVERS: { min: 1, max: ROSTER_MAX },
};

export function buildLaunchRecipe(body) {
  const topology = body.topology === "v2" ? "v2" : "v1";
  const uis = body.uis !== false;
  const obs = body.obs !== false;
  const openBrowsers = Boolean(body.openBrowsers);
  let stack = body.stack !== false;
  if (uis) {
    stack = true;
  }
  const base = allowedEnv({ topology, liveMix: true });
  const steps = [];
  if (obs) {
    steps.push({ target: "obs", env: base, label: "Grafana + Kibana" });
  }
  if (uis) {
    steps.push({ target: "uis", env: base, label: "Stack + product apps" });
  } else if (stack) {
    steps.push({ target: "up", env: base, label: "Stack" });
  }
  if (uis || stack) {
    steps.push({ target: "health", env: base, label: "Health" });
  }
  if (openBrowsers) {
    steps.push({ target: "open-uis", env: base, label: "Open browsers" });
  }
  if (steps.length === 0) {
    throw new Error("nothing to launch — turn on a switch");
  }
  return steps;
}

export function buildTrafficRecipe(body) {
  const topology = body.topology === "v2" ? "v2" : "v1";
  if (!["scenario", "live"].includes(body.kind))
    throw new Error("unknown traffic kind");
  const kind = body.kind;
  if (kind === "live") {
    const env = allowedEnv({
      topology,
      LIVE_RATE: body.rate,
      LIVE_RIDERS: body.riders,
      LIVE_DRIVERS: body.drivers,
      // The sliders can only move within what was onboarded, so the ceiling has
      // to leave them somewhere to go.
      LIVE_MAX_RIDERS: body.riders
        ? Math.ceil(Number(body.riders) * CEILING_FACTOR)
        : undefined,
      LIVE_MAX_DRIVERS: body.drivers
        ? Math.ceil(Number(body.drivers) * CEILING_FACTOR)
        : undefined,
    });
    const size =
      body.riders && body.drivers
        ? ` (${body.riders} riders, ${body.drivers} drivers)`
        : "";
    return [{ target: "live", env, label: `Live traffic${size}` }];
  }
  const scenario = scenarioCatalog[topology].find(row => row.id === body.id);
  const seed =
    typeof body.seed === "string" && SEED_RE.test(body.seed) ? body.seed : "";
  if (!scenario || !seed) {
    throw new Error("scenario needs ID S01–S08 and a numeric seed");
  }
  const quick = body.quick !== false;
  if (!quick && body.confirmFull !== true) {
    throw new Error("full-duration run needs confirmFull");
  }
  const { id } = scenario;
  const env = allowedEnv({ topology, quick, ID: id, SEED: seed });
  const steps = [{ target: "scenario", env, label: `${id} · ${scenario.name} · seed ${seed}` }];
  if (body.captureProfile) {
    if (!["static", "dynamic", "hybrid"].includes(body.captureProfile)) throw new Error("unknown evidence profile");
    steps.push({ target: "run-bundle", label: "Capture evidence",
      env: { ...env, INPUT_PROFILE: body.captureProfile, CAPTURE_ONLY: "1" } });
  }
  return steps;
}

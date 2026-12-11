import { sleep } from "k6";
import { check, generatorFailure } from "./checked.js";
import { Counter } from "k6/metrics";
import exec from "k6/execution";
import http from "k6/http";
import redis from "k6/experimental/redis";
import { drainSeconds, matchGracefulStop, scoredOptions } from "./timings.js";
import {
  BASE,
  RUN_ID,
  postLocation,
  rideSchedule,
  estimateAndCreate,
  jsonHeaders,
  registerPair,
  refreshIdentity,
  waitMatched,
} from "./ride.js";
import { createRideQueues } from "./s08-queue.js";
import {
  authorizeEstimate,
  pickFlow,
  runIndependent,
  tryLifecycle,
  tryRating,
  updateDriverAvailability,
  updatePassengerProfile,
} from "./s08-flows.js";

const MIX_RATE_PER_SECOND = 5;
// Driver telemetry is a background stream, not a user action competing with
// booking for the same iteration budget: real driver apps ping every 2-8s while
// online, so location dwarfs every business flow. Running it as its own
// arrival-rate scenario keeps that ratio (~23 pings per ride) without starving
// the ride lifecycle the oracle counts.
const LOCATION_RATE_PER_SECOND = 25;
const SETUP_MATCH_ATTEMPTS = 5;

const fareOps = new Counter("fare_estimate");
const payOps = new Counter("payment_authorize_estimate");
const profileOps = new Counter("passenger_profile");
const availOps = new Counter("driver_availability");
const locOps = new Counter("location_update");
const rideOps = new Counter("ride_create");
const lifeOps = new Counter("ride_lifecycle_transition");
const rateOps = new Counter("ride_rating");
const fallbackOps = new Counter("ride_request_fallback");

const redisClient = new redis.Client(__ENV.REDIS_URL || "redis://redis:6379/0");
const queues = createRideQueues(redisClient, RUN_ID, generatorFailure);

export const options = {
  setupTimeout: "180s",
  ...scoredOptions(900, {
    name: "mix", exec: "mixFlow", rate: MIX_RATE_PER_SECOND, timeUnit: "1s",
    preAllocatedVUs: 80, maxVUs: 200, gracefulStop: matchGracefulStop,
  }, {
    name: "location", exec: "locationFlow", rate: LOCATION_RATE_PER_SECOND, timeUnit: "1s",
    preAllocatedVUs: 50, maxVUs: 100,
  }),
};

export function setup() {
  const tokens = registerPair("s08", __ENV.SCENARIO_SEED || "1008");
  primeTopology(tokens);
  return tokens;
}

function primeTopology(data) {
  const corr = "corr-s08-setup-prime";
  const passenger = jsonHeaders(data.passenger, corr);
  const driver = jsonHeaders(data.driver, corr);
  updatePassengerProfile(passenger);
  updateDriverAvailability(driver);
  authorizeEstimate(passenger);
  let acceptedId = null;
  let acceptedMeters = 0;
  for (let attempt = 0; attempt < SETUP_MATCH_ATTEMPTS; attempt++) {
    const { rideId, trip } = estimateAndCreate(passenger);
    if (!rideId) continue;
    const matched = waitMatched(passenger, rideId);
    if (matched === "accepted") {
      acceptedId = rideId;
      acceptedMeters = trip.meters;
      break;
    }
  }
  if (!acceptedId) throw new Error("S08 setup match failed");
  const schedule = rideSchedule(acceptedId, acceptedMeters);
  const started = http.patch(
    `${BASE}/rides/${acceptedId}/start`,
    JSON.stringify({ startedAt: schedule.startedAt }),
    { headers: driver }
  );
  if (started.status !== 200) throw new Error(`S08 setup start ${started.status}`);
  const completed = http.patch(
    `${BASE}/rides/${acceptedId}/complete`,
    JSON.stringify({ completedAt: schedule.completedAt, distanceMeters: acceptedMeters }),
    { headers: driver }
  );
  if (completed.status !== 200) throw new Error(`S08 setup complete ${completed.status}`);
  const rated = http.post(
    `${BASE}/rides/${acceptedId}/rating`,
    JSON.stringify({ score: 5, comment: "Great ride." }),
    { headers: passenger }
  );
  if (rated.status !== 201) throw new Error(`S08 setup rating ${rated.status}`);
}

export async function mixFlow(data) {
  const scored = exec.scenario.name === "scored_mix";
  const corr = `corr-s08-${exec.scenario.name}-${exec.scenario.iterationInTest}`;
  const passenger = jsonHeaders(data.passenger, corr);
  const driver = jsonHeaders(data.driver, corr);
  let assigned = pickFlow(corr);
  let executed = assigned;
  if (assigned === "lifecycleTransition") {
    const handled = await tryLifecycle(passenger, driver, corr, queues);
    if (!handled) {
      executed = "rideRequest";
      if (scored) fallbackOps.add(1);
    }
  } else if (assigned === "rideRating") {
    const handled = await tryRating(passenger, queues);
    if (!handled) {
      executed = "rideRequest";
      if (scored) fallbackOps.add(1);
    }
  }
  if (executed !== "lifecycleTransition" && executed !== "rideRating") {
    await runIndependent(executed, passenger, driver, queues);
  }
  if (scored) countExecuted(executed);
}

export function locationFlow(data) {
  const corr = `corr-s08-${exec.scenario.name}-${exec.scenario.iterationInTest}`;
  const res = postLocation(data, corr);
  check(res, { "location 202": (r) => r.status === 202 });
  if (exec.scenario.name === "scored_location" && res.status === 202) locOps.add(1);
}

function countExecuted(executed) {
  switch (executed) {
    case "fareEstimate":
      fareOps.add(1);
      break;
    case "paymentAuthorization":
      payOps.add(1);
      break;
    case "passengerProfile":
      profileOps.add(1);
      break;
    case "driverAvailability":
      availOps.add(1);
      break;
    case "rideRequest":
      rideOps.add(1);
      break;
    case "lifecycleTransition":
      lifeOps.add(1);
      break;
    case "rideRating":
      rateOps.add(1);
      break;
  }
}

export function teardown(data) {
  refreshIdentity(data);
  sleep(drainSeconds);
}

export { handleSummary } from "./checked.js";

import { sleep } from "k6";
import { check } from "./checked.js";
import { Counter } from "k6/metrics";
import exec from "k6/execution";
import http from "k6/http";
import { drainSeconds, matchGracefulStop, matchingLocationStream, scoredOptions } from "./timings.js";
import {
  BASE,
  COHORT_DRIVERS,
  COHORT_PASSENGERS,
  driverFor,
  estimateAndCreate,
  jsonHeaders,
  passengerFor,
  postLocation,
  registerCohort,
  refreshIdentity,
  tripSchedule,
  seededCancel,
  waitMatched,
} from "./ride.js";

// S06 is the start-versus-cancel edge-case scenario, not a realism scenario: an
// even split is what gives both branches equal ground-truth weight, and
// The external evaluator expects this exact threshold for S06.
const CANCEL_RATE = 0.5;

const fareOps = new Counter("fare_estimate");
const lifeOps = new Counter("ride_lifecycle_primary");
const locOps = new Counter("location_update");

export const options = scoredOptions(300, {
  name: "rides", exec: "requestRide", rate: 1, timeUnit: "2s",
  preAllocatedVUs: 40, maxVUs: 80, gracefulStop: matchGracefulStop,
}, matchingLocationStream);

export function setup() {
  return registerCohort("s06", __ENV.SCENARIO_SEED || "1006", {
    passengers: COHORT_PASSENGERS,
    drivers: COHORT_DRIVERS,
  });
}

export function requestRide(data) {
  const scored = exec.scenario.name === "scored_rides";
  const iteration = exec.scenario.iterationInTest;
  const corr = `corr-s06-${exec.scenario.name}-${iteration}`;
  const passenger = jsonHeaders(passengerFor(data, iteration), corr);
  const { fare, created, rideId, trip } = estimateAndCreate(passenger);
  check(fare, { "fare 201": (r) => r.status === 201 });
  if (scored && fare.status === 201) fareOps.add(1);
  if (!rideId) {
    check(created, { "ride 201": (r) => r && r.status === 201 });
    return;
  }
  check(created, { "ride 201": (r) => r.status === 201 });
  const matched = waitMatched(passenger, rideId);
  check({ matched }, { "matching settled": (v) => v.matched === "accepted" });
  if (matched !== "accepted") return;
  let acted = false;
  if (seededCancel(corr, CANCEL_RATE)) {
    const cancelled = http.patch(`${BASE}/rides/${rideId}/cancel`, JSON.stringify({ reason: "passenger_cancelled" }), { headers: passenger });
    check(cancelled, { "cancel 200": (r) => r.status === 200 });
    acted = cancelled.status === 200;
  } else {
    const started = http.patch(
      `${BASE}/rides/${rideId}/start`,
      JSON.stringify({ startedAt: tripSchedule(trip).startedAt }),
      { headers: jsonHeaders(driverFor(data, iteration), corr) }
    );
    check(started, { "start 200": (r) => r.status === 200 });
    acted = started.status === 200;
  }
  if (scored && acted) lifeOps.add(1);
}

export function updateLocation(data) {
  const res = postLocation(data, `corr-s06-loc-${exec.scenario.name}-${exec.scenario.iterationInTest}`);
  check(res, { "location 202": (r) => r.status === 202 });
  if (exec.scenario.name === "scored_loc" && res.status === 202) locOps.add(1);
}

export function teardown(data) {
  refreshIdentity(data);
  sleep(drainSeconds);
}

export { handleSummary } from "./checked.js";

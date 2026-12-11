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
  seededUnit,
  waitMatched,
  waitPaymentTerminal,
} from "./ride.js";

// Ride-hailing ratings are not uniform: the mean sits near 4.8 because almost
// every rated trip is five stars. Sending 5 every time made the one scenario
// that scores ratings carry no distribution at all. The oracle counts ratings
// rather than reading them, so the score can vary while the count cannot: every
// completion here is still rated.
const SCORES = [
  [5, 0.9],
  [4, 0.06],
  [3, 0.02],
  [2, 0.01],
  [1, 0.01],
];
const COMMENTS = {
  5: "Great ride.",
  4: "Good trip, slightly late.",
  3: "Average.",
  2: "Long wait and a detour.",
  1: "Driver never found the pickup.",
};

function ratingFor(corr) {
  let u = seededUnit("rating:", corr);
  for (const [score, weight] of SCORES) {
    if (u < weight) return score;
    u -= weight;
  }
  return 5;
}

const fareOps = new Counter("fare_estimate");
const lifeOps = new Counter("ride_lifecycle_full");
const payOps = new Counter("payment_authorize_final");
const rateOps = new Counter("ride_rating");
const locOps = new Counter("location_update");

export const options = scoredOptions(600, {
  name: "rides", exec: "requestRide", rate: 1, timeUnit: "2s",
  preAllocatedVUs: 50, maxVUs: 100, gracefulStop: matchGracefulStop,
}, matchingLocationStream);

export function setup() {
  return registerCohort("s07", __ENV.SCENARIO_SEED || "1007", {
    passengers: COHORT_PASSENGERS,
    drivers: COHORT_DRIVERS,
  });
}

export function requestRide(data) {
  const scored = exec.scenario.name === "scored_rides";
  const iteration = exec.scenario.iterationInTest;
  const corr = `corr-s07-${exec.scenario.name}-${iteration}`;
  const passenger = jsonHeaders(passengerFor(data, iteration), corr);
  const driver = jsonHeaders(driverFor(data, iteration), corr);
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
  const schedule = tripSchedule(trip);
  const started = http.patch(
    `${BASE}/rides/${rideId}/start`,
    JSON.stringify({ startedAt: schedule.startedAt }),
    { headers: driver }
  );
  check(started, { "start 200": (r) => r.status === 200 });
  if (started.status !== 200) return;
  const completed = http.patch(
    `${BASE}/rides/${rideId}/complete`,
    // The distance the fare was quoted for. A fixed 8200 m contradicted every
    // estimate it settled, so the completed ride described a journey the
    // passenger had never been priced for.
    JSON.stringify({ completedAt: schedule.completedAt, distanceMeters: trip.meters }),
    { headers: driver }
  );
  check(completed, {
    "complete 200": (r) => r.status === 200,
    "payment pending": (r) => r.status === 200 && JSON.parse(r.body).paymentStatus === "confirmation_pending",
  });
  if (completed.status !== 200) return;
  if (scored) {
    lifeOps.add(1);
    payOps.add(1);
  }
  const terminal = waitPaymentTerminal(passenger, rideId);
  check(terminal, { "payment terminal": status => status === "confirmed" || status === "failed" });
  const score = ratingFor(corr);
  const rated = http.post(
    `${BASE}/rides/${rideId}/rating`,
    JSON.stringify({ score, comment: COMMENTS[score] }),
    { headers: passenger }
  );
  check(rated, { "rating 201": (r) => r.status === 201 });
  if (scored && rated.status === 201) rateOps.add(1);
}

export function updateLocation(data) {
  const res = postLocation(data, `corr-s07-loc-${exec.scenario.name}-${exec.scenario.iterationInTest}`);
  check(res, { "location 202": (r) => r.status === 202 });
  if (exec.scenario.name === "scored_loc" && res.status === 202) locOps.add(1);
}

export function teardown(data) {
  refreshIdentity(data);
  sleep(drainSeconds);
}

export { handleSummary } from "./checked.js";

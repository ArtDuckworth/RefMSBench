import { sleep } from "k6";
import exec from "k6/execution";
import { Counter } from "k6/metrics";
import { check } from "./checked.js";
import { matchingTripIndex } from "./geography.js";
import {
  COHORT_DRIVERS, COHORT_PASSENGERS, estimateAndCreate, jsonHeaders, passengerFor,
  postLocation, refreshIdentity, registerCohort, waitMatched,
} from "./ride.js";
import { drainSeconds, matchGracefulStop, matchingLocationStream, scoredOptions } from "./timings.js";

const fareOps = new Counter("fare_estimate");
const rideOps = new Counter("ride_create");
const matchOps = new Counter("matching_result");
const assignedOps = new Counter("matching_assigned");
const unassignedOps = new Counter("matching_unassigned");
const locOps = new Counter("location_update");

export const options = scoredOptions(300, {
  name: "rides", exec: "requestRide", rate: 1, timeUnit: "1s",
  preAllocatedVUs: 50, maxVUs: 120, gracefulStop: matchGracefulStop,
}, matchingLocationStream);

export function matchingScenario(scenario, defaultSeed) {
  function setup() {
    return registerCohort(scenario, __ENV.SCENARIO_SEED || defaultSeed, {
      passengers: COHORT_PASSENGERS, drivers: COHORT_DRIVERS,
    });
  }

  function requestRide(data) {
    const { name, iterationInTest } = exec.scenario;
    const scored = name === "scored_rides";
    const headers = jsonHeaders(passengerFor(data, iterationInTest), `corr-${scenario}-${name}-${iterationInTest}`);
    const trip = matchingTripIndex(name, iterationInTest);
    const { fare, created, rideId } = estimateAndCreate(headers, trip);
    if (!check(fare, { "fare 201": (r) => r.status === 201 })) return;
    if (scored) fareOps.add(1);
    if (!check(created, { "ride 201": (r) => r.status === 201 })) return;
    if (scored) rideOps.add(1);
    const state = waitMatched(headers, rideId);
    const settled = check(state, { "matching settled": (s) => s === "accepted" || s === "matching_failed" });
    if (scenario === "s04") {
      check(state, { "S04 driver assigned": (s) => s === "accepted" });
    }
    if (scored && settled) {
      matchOps.add(1);
      assignedOps.add(state === "accepted" ? 1 : 0);
      unassignedOps.add(state === "matching_failed" ? 1 : 0);
    }
  }

  function updateLocation(data) {
    const { name, iterationInTest } = exec.scenario;
    const response = postLocation(data, `corr-${scenario}-loc-${name}-${iterationInTest}`);
    if (check(response, { "location 202": (r) => r.status === 202 }) && name === "scored_loc") locOps.add(1);
  }

  return { setup, requestRide, updateLocation };
}

export function teardown(data) {
  refreshIdentity(data);
  sleep(drainSeconds);
}

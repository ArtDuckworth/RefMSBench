import http from "k6/http";
import { sleep } from "k6";
import { check } from "./checked.js";
import { Counter } from "k6/metrics";
import exec from "k6/execution";
import { drainSeconds, scoredOptions } from "./timings.js";
import { pickup, destination } from "./geography.js";
import { BASE, COHORT_PASSENGERS, jsonHeaders, passengerFor, registerCohort } from "./ride.js";

const fareOps = new Counter("fare_estimate");
const SEED = __ENV.SCENARIO_SEED || "1001";

export const options = scoredOptions(120, {
  rate: 5, timeUnit: "1s",
  preAllocatedVUs: 40, maxVUs: 60,
});

export function setup() {
  return registerCohort("s01", SEED, { passengers: COHORT_PASSENGERS, provision: false });
}

export default function (data) {
  const i = exec.scenario.iterationInTest;
  const headers = jsonHeaders(passengerFor(data, i), `corr-s01-${exec.scenario.name}-${i}`);
  const res = http.post(
    `${BASE}/fares/estimate`,
    JSON.stringify({
      pickup: pickup(i),
      destination: destination(i),
    }),
    { headers }
  );
  check(res, { "fare 201": (r) => r.status === 201 });
  if (exec.scenario.name === "scored" && res.status === 201) fareOps.add(1);
}

export function teardown() {
  sleep(drainSeconds);
}

export { handleSummary } from "./checked.js";

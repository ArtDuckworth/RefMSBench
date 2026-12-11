import { sleep } from "k6";
import { Counter } from "k6/metrics";
import exec from "k6/execution";
import { drainSeconds, scoredOptions } from "./timings.js";
import { COHORT_PASSENGERS, authorizeOwnedEstimate, jsonHeaders, passengerFor, registerCohort } from "./ride.js";

const ops = new Counter("payment_authorize_estimate");

export const options = scoredOptions(120, {
  rate: 2, timeUnit: "1s",
  preAllocatedVUs: 20, maxVUs: 30,
});

export function setup() {
  return registerCohort("s02", __ENV.SCENARIO_SEED || "1002", {
    passengers: COHORT_PASSENGERS,
    provision: false,
  });
}

export default function (data) {
  const i = exec.scenario.iterationInTest;
  const headers = jsonHeaders(passengerFor(data, i), `corr-s02-${exec.scenario.name}-${i}`);
  const res = authorizeOwnedEstimate(headers);
  if (exec.scenario.name === "scored" && res.status === 200) ops.add(1);
}

export function teardown() {
  sleep(drainSeconds);
}

export { handleSummary } from "./checked.js";

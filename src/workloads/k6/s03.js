import { sleep } from "k6";
import { check } from "./checked.js";
import { Counter } from "k6/metrics";
import exec from "k6/execution";
import { drainSeconds, scoredOptions } from "./timings.js";
import { COHORT_DRIVERS, postLocation, registerCohort } from "./ride.js";

const ops = new Counter("location_update");

export const options = scoredOptions(120, {
  rate: 20, timeUnit: "1s",
  preAllocatedVUs: 40, maxVUs: 80,
});

export function setup() {
  return registerCohort("s03", __ENV.SCENARIO_SEED || "1003", { drivers: COHORT_DRIVERS });
}

export default function (data) {
  const i = exec.scenario.iterationInTest;
  const res = postLocation(data, `corr-s03-${exec.scenario.name}-${i}`);
  check(res, { "location 202": (r) => r.status === 202 });
  if (exec.scenario.name === "scored" && res.status === 202) ops.add(1);
}

export function teardown() {
  sleep(drainSeconds);
}

export { handleSummary } from "./checked.js";

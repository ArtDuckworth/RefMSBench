import { check as k6check } from "k6";
import { Counter } from "k6/metrics";
import exec from "k6/execution";
const failures = new Counter("operation_failures");
export function check(value, predicates, tags = {}) {
  const ok = k6check(value, predicates, tags);
  // k6 setup/teardown run with __VU=0 and have no scenario context.
  if (__VU > 0 && exec.scenario.name.startsWith("scored")) failures.add(ok ? 0 : 1, tags);
  return ok;
}
export function generatorFailure(message) {
  failures.add(1, { operation: "generator" });
  throw new Error(message);
}
export function handleSummary(data) {
  return { "/out/effective-workload.json": JSON.stringify({
    executionMode: __ENV.QUICK === "1" ? "quick" : "full",
    // data.options contains summary formatting only. Execution options include
    // the actual scenario schedule and any command-line/environment overrides.
    options: exec.test.options,
    testRunDurationMs: data.state.testRunDurationMs,
    runId: __ENV.RUN_ID, scenarioId: __ENV.SCENARIO_ID, seed: __ENV.SCENARIO_SEED,
    cohorts: { passengers: __ENV.COHORT_PASSENGERS || "scenario-default", drivers: __ENV.COHORT_DRIVERS || "scenario-default" }
  }, null, 2) };
}

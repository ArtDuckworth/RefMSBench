const quick = __ENV.QUICK === "1";
const warmupDuration = quick ? "5s" : "30s";
export const drainSeconds = quick ? 5 : 30;

export function scoredOptions(seconds, ...streams) {
  const duration = quick ? "10s" : `${seconds}s`;
  const phases = streams.flatMap(({ name, ...settings }) => {
    const suffix = name ? `_${name}` : "";
    // Let a request started just before the boundary finish. This allowance
    // adds no arrivals and leaves the measured interval and drain unchanged.
    // Matching workflows specify their own longer grace period.
    const stream = { executor: "constant-arrival-rate", gracefulStop: "15s", ...settings };
    return [
      [`warmup${suffix}`, { ...stream, startTime: "0s", duration: warmupDuration }],
      [`scored${suffix}`, { ...stream, startTime: warmupDuration, duration }],
    ];
  });
  return {
    thresholds: { operation_failures: ["count==0"], checks: ["rate>0.99"] },
    scenarios: Object.fromEntries(phases),
  };
}

export const matchingLocationStream = {
  name: "loc", exec: "updateLocation", rate: 2, timeUnit: "1s",
  preAllocatedVUs: 5, maxVUs: 15,
};

// A matching workflow may consume its full 30s budget when offers expire (S05),
// so settlement polling and graceful stop must both outlast that budget or
// in-flight rides would be cut off and the exact operation counts would fail.
export const matchSettleTimeoutSeconds = 40;
export const matchSettlePollSeconds = 0.25;
export const matchGracefulStop = "60s";

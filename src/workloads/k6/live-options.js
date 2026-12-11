import { TIME_SCALE } from "./live-model.js";
import { CEILING_FACTOR, sizeRoster } from "./live-sizing.mjs";
export const RATE = Number(__ENV.LIVE_RATE || 1);
export const DURATION = __ENV.LIVE_DURATION || "24h";
export const SIGNUPS_PER_MINUTE = Number(__ENV.LIVE_SIGNUPS_PER_MINUTE || 1);
export const REAP = __ENV.LIVE_REAP !== "0";

// A ride still unmatched after this long is abandoned by the simulator: the
// matching workflow budget is 30s, so nothing legitimate takes longer.
export const MATCH_GIVE_UP_MS = 60000;
// A transition that fails is retried this many times before the simulator gives
// up on the outcome it drew and settles the ride by whatever route is open.
export const TRANSITION_ATTEMPTS = 4;
export const RETRY_BACKOFF_MS = 2500;
// Distance used to retire a ride inherited from a dead run, where the real
// trip length is unknowable.
export const REAP_DISTANCE_METERS = 8200;

export const ADMIN_EMAIL = "admin@refmsbench.local";
export const ADMIN_PASSWORD = "refmsbench-admin";

// Roster the demand needs (Little's Law, in live-sizing.mjs).
export const SIZED = sizeRoster({
  rate: RATE,
  timeScale: TIME_SCALE,
  signupsPerMinute: SIGNUPS_PER_MINUTE,
});
export const BOOKING_RATE = SIZED.bookingRate;
export const CONCURRENT_RIDES = SIZED.concurrentRides;
export const ACTIVE_DRIVERS = Number(__ENV.LIVE_DRIVERS || SIZED.drivers);
export const ACTIVE_RIDERS = Number(__ENV.LIVE_RIDERS || SIZED.riders);

/**
 * Accounts onboarded, as opposed to accounts taking part. The Command centre
 * sliders move the active population while traffic runs, and k6 cannot enlarge
 * `setup()` data once a run has started, so the ceiling is registered up front
 * and the sliders choose how much of it participates. Drivers above the line are
 * taken off shift, which is what makes them unmatchable; riders above it are
 * simply not selected.
 */
export const DRIVER_CEILING = Number(
  __ENV.LIVE_MAX_DRIVERS || ACTIVE_DRIVERS * CEILING_FACTOR,
);
export const RIDER_CEILING = Number(
  __ENV.LIVE_MAX_RIDERS || ACTIVE_RIDERS * CEILING_FACTOR,
);

// Sized for the ceiling, not the active window: a slider pushed to the top must
// not leave the new drivers invisible to the nearby search, and the poll rate
// has to carry the rides the larger fleet then takes.
export const CEILING_SIZED = sizeRoster({
  rate: (RATE * DRIVER_CEILING) / Math.max(1, ACTIVE_DRIVERS),
  timeScale: TIME_SCALE,
  signupsPerMinute: SIGNUPS_PER_MINUTE,
});
export const PING_RATE = Number(
  __ENV.LIVE_PING_RATE || Math.max(4, Math.ceil(DRIVER_CEILING / 20)),
);
export const LIFECYCLE_RATE = Number(
  __ENV.LIVE_LIFECYCLE_RATE || CEILING_SIZED.lifecycleRate,
);

/**
 * VU pool for an arrival-rate scenario. These executors drop iterations when
 * every VU is busy and report it as a warning rather than a failure, so the
 * pools have to scale with the configured rate rather than sit at whatever the
 * default rate needed. Little's Law once more: rate times iteration duration is
 * how many run concurrently, and the ceiling absorbs the latency tail.
 */
export function pool(ratePerSecond, iterationSeconds) {
  const busy = Math.max(1, ratePerSecond * iterationSeconds);
  return {
    preAllocatedVUs: Math.max(5, Math.ceil(busy * 3)),
    maxVUs: Math.max(20, Math.ceil(busy * 12)),
  };
}

export const options = {
  setupTimeout: "600s",
  // Onboarding batches a cohort per stage; k6 defaults to 6 parallel requests
  // per host, which would serialise them back into round trips.
  batch: 40,
  batchPerHost: 40,
  scenarios: {
    riders: {
      executor: "constant-arrival-rate",
      exec: "riderFlow",
      rate: RATE,
      timeUnit: "1s",
      duration: DURATION,
      // A booking is an estimate then a ride request, back to back.
      ...pool(RATE, 0.5),
      gracefulStop: "15s",
    },
    signups: {
      executor: "constant-arrival-rate",
      exec: "signupFlow",
      rate: SIGNUPS_PER_MINUTE,
      timeUnit: "60s",
      duration: DURATION,
      // Register, login, profile, then a first estimate or booking, and the two
      // password hashes in there dominate.
      ...pool(SIGNUPS_PER_MINUTE / 60, 1.5),
      gracefulStop: "15s",
    },
    lifecycle: {
      executor: "constant-arrival-rate",
      exec: "lifecycleFlow",
      rate: LIFECYCLE_RATE,
      timeUnit: "1s",
      duration: DURATION,
      // A few Redis probes and at most one gateway call.
      ...pool(LIFECYCLE_RATE, 0.3),
      gracefulStop: "15s",
    },
    telemetry: {
      executor: "constant-arrival-rate",
      exec: "telemetryFlow",
      rate: PING_RATE,
      timeUnit: "1s",
      duration: DURATION,
      ...pool(PING_RATE, 0.2),
      gracefulStop: "15s",
    },
    shifts: {
      executor: "constant-arrival-rate",
      exec: "shiftFlow",
      rate: 1,
      timeUnit: "20s",
      duration: DURATION,
      preAllocatedVUs: 2,
      maxVUs: 5,
      gracefulStop: "15s",
    },
    // Brings the fleet in line with the driver slider, one driver per iteration
    // so a large move arrives as a shift change rather than as a step. One VU
    // keeps the applied count serialised.
    roster: {
      executor: "constant-arrival-rate",
      exec: "rosterFlow",
      rate: 4,
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: 1,
      maxVUs: 1,
      gracefulStop: "5s",
    },
  },
};

import { check } from "k6";
import { matchingTripIndex, pickup } from "../geography.js";
import { pingObservedIso, reporterAccount } from "../ride.js";
import { matchGracefulStop, matchingLocationStream, scoredOptions } from "../timings.js";

export const options = { vus: 1, iterations: 1, thresholds: { checks: ["rate==1"] } };

export default function () {
  check(reporterAccount(0), {
    "first reporter has matching fixture credentials": (r) =>
      r.id === "drv_reporter0001" && r.email === "reporter-0001@refmsbench.local",
    "custom cohort keeps stable distinct identities": () =>
      reporterAccount(11).id === "drv_reporter0012" &&
      reporterAccount(11).email === "reporter-0012@refmsbench.local",
  });
  const warmCells = new Set();
  const measuredCells = new Set();
  for (let i = 0; i <= 30; i++) warmCells.add(JSON.stringify(pickup(matchingTripIndex("warmup_rides", i))));
  for (let i = 0; i <= 300; i++) measuredCells.add(JSON.stringify(pickup(matchingTripIndex("scored_rides", i))));
  function rejected(phase, i) {
    try {
      matchingTripIndex(phase, i);
      return false;
    } catch (_) {
      return true;
    }
  }
  check(null, {
    "S04 and S05 preserve measured pickups at both boundaries": () =>
      matchingTripIndex("scored_rides", 0) === 0 && matchingTripIndex("scored_rides", 300) === 300,
    "warm-up cannot reuse any measured pickup including boundary arrivals": () =>
      warmCells.size === 31 && measuredCells.size === 301 &&
      Array.from(warmCells).every((p) => !measuredCells.has(p)),
    "out-of-grid matching indices cannot silently wrap": () =>
      rejected("warmup_rides", 40) && rejected("scored_rides", 360) &&
      rejected("scored_rides", -1) && rejected("other", 3),
  });
  const base = Date.parse(__ENV.DOMAIN_START_AT || "2026-01-01T00:00:00Z");
  const offset = (i, phase) => Date.parse(pingObservedIso(i, phase)) - base;
  for (const suffix of ["", "_loc", "_location"]) {
    const warm = "warmup" + suffix;
    const scored = "scored" + suffix;
    check(suffix, {
      ["clock starts after the fixture " + warm]: () => offset(0, warm) === 1,
      ["no repeated time across phases " + scored]: () =>
        offset(750, warm) === 751 && offset(0, scored) === 1001,
      ["strict order within measurement " + scored]: () =>
        offset(100, scored) === 1101 && offset(101, scored) === 1102,
      ["fleet remains fresh at last boundary " + scored]: () =>
        offset(22500, scored) === 23501 && offset(22500, scored) < 60000,
    });
  }
  const { scenarios } = scoredOptions(300, {
    name: "rides", rate: 1, timeUnit: "1s", gracefulStop: matchGracefulStop,
  }, matchingLocationStream);
  const quick = __ENV.QUICK === "1";
  const boundary = quick ? "5s" : "30s";
  const scoredDuration = quick ? "10s" : "300s";
  check(scenarios, {
    "warm-up starts at zero and ends at the arrival boundary": (s) =>
      s.warmup_loc.startTime === "0s" && s.warmup_loc.duration === boundary,
    "measurement starts on schedule": (s) =>
      s.scored_loc.startTime === boundary && s.scored_loc.duration === scoredDuration,
    "location rate remains independent of the ride rate": (s) =>
      s.scored_loc.rate === 2 && s.scored_rides.rate === 1,
    "in-flight location calls have a separate grace period": (s) =>
      s.warmup_loc.gracefulStop === "15s" && s.scored_loc.gracefulStop === "15s",
    "ride settlement still has the full allowance": (s) =>
      s.warmup_rides.gracefulStop === "60s" && s.scored_rides.gracefulStop === "60s",
  });
}

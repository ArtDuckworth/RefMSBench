import { createLifecycle } from "./live-lifecycle.js";
import {
  RATE,
  REAP,
  MATCH_GIVE_UP_MS,
  REAP_DISTANCE_METERS,
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  SIZED,
  BOOKING_RATE,
  CONCURRENT_RIDES,
  ACTIVE_DRIVERS,
  ACTIVE_RIDERS,
  DRIVER_CEILING,
  RIDER_CEILING,
  PING_RATE,
  LIFECYCLE_RATE,
} from "./live-options.js";
export { options } from "./live-options.js";
/**
 * Continuous city traffic for Command centre. Not a scored scenario — no
 * oracle windows, no operation-count thresholds. Stop with docker rm -f
 * refmsbench-k6-live (make live-stop).
 *
 * A population of riders and drivers signs up, goes on shift, and rides. Rides
 * advance when their simulated pickup or trip is actually over, on the wall
 * clock, so the timers on the operator board mean what they say. See the
 * public live workload configuration.
 */
import exec from "k6/execution";
import http from "k6/http";
import redis from "k6/experimental/redis";
import { check, sleep } from "k6";
import { Counter } from "k6/metrics";
import { BASE } from "./ride.js";
import { TIME_SCALE, tripEnds, unit } from "./live-model.js";
import { authed, plainHeaders } from "./live-sessions.js";
import { onboardDrivers, onboardRider, onboardRiders, parkDrivers, pingDriver } from "./live-onboarding.js";
import { createJournal, createRoster } from "./live-storage.js";
import { ONLINE_RATE, RIDER_MIX, TARGET_UTILISATION } from "./live-sizing.mjs";

const redisClient = new redis.Client(__ENV.REDIS_URL || "redis://redis:6379/0");
// Stable namespace: a restarted live run must reclaim the rides it left in
// flight. Keying the journal by run id stranded them in accepted or started
// with no server-side reaper to recover, which is what produced multi-day
// waits on the operator board.
const journal = createJournal(redisClient, "city");
const roster = createRoster(redisClient, "city");
const FALLBACK_WINDOW = { riders: ACTIVE_RIDERS, drivers: ACTIVE_DRIVERS };

// How many of the onboarded actors are taking part, clamped to what was actually
// onboarded so a slider left at the ceiling from a larger previous run cannot
// index past the roster.
async function activeWindow(data) {
  const active = await roster.active(FALLBACK_WINDOW);
  return {
    riders: Math.max(1, Math.min(data.riders.length, active.riders)),
    drivers: Math.max(1, Math.min(data.drivers.length, active.drivers)),
  };
}

// Rides the simulator had to settle by force rather than by the outcome it drew.
// Worth watching on a long run: a rising count means transitions are failing,
// and each one is a ride that would otherwise have held a driver for good.
const ridesForced = new Counter("live_rides_forced");
const ridesStranded = new Counter("live_rides_stranded");
// Shift changes the roster worker made to follow the driver slider.
const rosterShifts = new Counter("live_roster_shifts");

function corrFor(kind) {
  return `corr-live-${kind}-${exec.vu.idInTest}-${exec.scenario.iterationInTest}`;
}

/**
 * Blocks until the platform can actually serve a login. `make live` is normally
 * run straight after `make up` or `make reset`, and the gateway refuses
 * connections for a few seconds after either; without this, setup raced the
 * stack and failed with every registration refused. Admin login is a better
 * readiness signal than a TCP connect because it also proves identity-service
 * and its store are up, and the reaper needs the token anyway.
 */
function waitForPlatform(timeoutSeconds) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  let attempts = 0;
  for (;;) {
    const res = http.post(
      `${BASE}/auth/login`,
      JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
      { headers: plainHeaders() },
    );
    if (res.status === 200) {
      if (attempts) {
        console.log(
          `live: platform ready after ${attempts} retr${attempts === 1 ? "y" : "ies"}`,
        );
      }
      return JSON.parse(res.body).accessToken;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `live: platform not ready after ${timeoutSeconds}s (last status ${res.status})`,
      );
    }
    attempts += 1;
    sleep(1);
  }
}

/**
 * Drains rides left behind by a previous live run. There is no server-side ride
 * reaper, so anything still accepted or started when a run dies would age
 * forever on the operator board. start and complete are not restricted to the
 * ride's own driver, so any driver token can retire them; cancel is
 * passenger-only, so a ride still stuck in requested is only reported.
 *
 * This sees the newest 100 rides and no further, which is all `/admin/rides`
 * returns. That covers what a run leaves behind, because a ride in flight is by
 * definition a recent one, but it is why the lifecycle worker settles its own
 * failures rather than relying on the next run to sweep them: past a few
 * minutes a leaked ride is out of view here for good.
 */
function reapStaleRides(adminToken, driver) {
  const listed = http.get(`${BASE}/admin/rides`, {
    headers: {
      Authorization: `Bearer ${adminToken}`,
      accept: "application/json",
    },
  });
  if (listed.status !== 200) {
    console.warn(
      `live: admin rides ${listed.status}, skipping stale-ride sweep`,
    );
    return;
  }
  const rides = JSON.parse(listed.body).rides || [];
  let retired = 0;
  let unmatched = 0;
  for (const ride of rides) {
    if (ride.status === "accepted") {
      const started = authed(
        "PATCH",
        `${BASE}/rides/${ride.rideId}/start`,
        { startedAt: new Date().toISOString() },
        driver,
      );
      if (started.status !== 200) {
        continue;
      }
    } else if (ride.status !== "started") {
      if (ride.status === "requested") {
        unmatched += 1;
      }
      continue;
    }
    const done = authed(
      "PATCH",
      `${BASE}/rides/${ride.rideId}/complete`,
      {
        completedAt: new Date().toISOString(),
        distanceMeters: REAP_DISTANCE_METERS,
      },
      driver,
    );
    if (done.status === 200) {
      retired += 1;
    }
  }
  console.log(
    `live: retired ${retired} ride(s) that were still in flight` +
      (unmatched
        ? `; ${unmatched} stuck unmatched, clear with make reset`
        : ""),
  );
}

export async function setup() {
  const adminToken = waitForPlatform(120);
  console.log(
    `live: onboarding ${RIDER_CEILING} rider(s) and ${DRIVER_CEILING} driver(s); ` +
      `${ACTIVE_RIDERS} and ${ACTIVE_DRIVERS} of them active to start`,
  );
  const started = Date.now();
  const riders = onboardRiders(RIDER_CEILING);
  const drivers = onboardDrivers(DRIVER_CEILING);
  // Onboarding is dominated by PBKDF2 in identity-service, not by round trips,
  // so this is CPU time on the stack rather than something to tune away.
  console.log(
    `live: onboarded in ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
  if (riders.length === 0 || drivers.length === 0) {
    throw new Error(
      `live: onboarded ${riders.length} rider(s) and ${drivers.length} driver(s)`,
    );
  }

  // Onboarding puts the whole ceiling on shift, because that is what creates the
  // driver-service row. Park the part above the active window so the fleet the
  // slider asked for is the fleet matching can reach.
  const active = {
    riders: Math.min(riders.length, ACTIVE_RIDERS),
    drivers: Math.min(drivers.length, ACTIVE_DRIVERS),
  };
  const parked = parkDrivers(drivers.slice(active.drivers));
  await roster.publish(
    { riders: riders.length, drivers: drivers.length },
    active,
  );

  console.log(
    `live: ${active.riders}/${riders.length} rider(s) and ${active.drivers}/${drivers.length} ` +
      `driver(s) active (${parked} parked), ${RATE}/s rider actions, ${TIME_SCALE}x ride durations`,
  );
  console.log(
    `live: ${BOOKING_RATE.toFixed(2)} booking(s)/s x ` +
      `${SIZED.occupancySeconds.toFixed(0)}s occupancy = ` +
      `${CONCURRENT_RIDES.toFixed(1)} concurrent ride(s), ${PING_RATE} ping(s)/s, ` +
      `${LIFECYCLE_RATE} lifecycle poll(s)/s`,
  );
  const needed = Math.ceil(
    CONCURRENT_RIDES / (TARGET_UTILISATION * ONLINE_RATE),
  );
  if (active.drivers < needed) {
    console.warn(
      `live: ${active.drivers} active driver(s) for demand that needs ~${needed}; ` +
        "expect rides to end in matching_failed. Raise the driver slider or " +
        "LIVE_DRIVERS, or lower LIVE_RATE or LIVE_TIME_SCALE.",
    );
  }
  if (REAP) {
    reapStaleRides(adminToken, drivers[0]);
  }
  return { riders, drivers };
}

/**
 * Retires the rides still in flight when traffic stops. Steady state holds
 * roughly `CONCURRENT_RIDES` of them, and nothing on the server side would ever
 * finish them, so without this every stop leaves a batch to age on the board
 * until the next run sweeps them up. Needs k6 to shut down gracefully, which is
 * why `make live-stop` asks the container to stop before removing it.
 */
export function teardown(data) {
  if (!REAP) {
    return;
  }
  let adminToken;
  try {
    adminToken = waitForPlatform(10);
  } catch (e) {
    console.warn(
      `live: ${e.message}; in-flight rides left for the next run to sweep`,
    );
    return;
  }
  reapStaleRides(adminToken, data.drivers[0]);
}

// Trip demand is concentrated: a minority of riders take most of the trips.
// Skewing a uniform draw biases selection toward the front of the roster, which
// is the shape reported for ride-hailing trip frequency. The exponent is mild
// on purpose — a sharper skew would keep handing concurrent rides to the same
// few riders, which no rider does.
function pickRider(data, key, activeRiders) {
  const u = Math.pow(unit("rider", key), 1.5);
  return data.riders[Math.min(activeRiders - 1, Math.floor(activeRiders * u))];
}

function driverFor(data, driverId) {
  const own = data.drivers.find((d) => d.driverId === driverId);
  // Seeded topology drivers have no identity account. start and complete are
  // not owner-checked, so the ride still retires, but the acting driver is not
  // the assigned one. A live fleet that pings continuously outranks the seeded
  // fixtures in the freshness index, which makes this the rare case.
  return own || data.drivers[0];
}

function estimateFare(rider, corr) {
  const { pickup, destination } = tripEnds(corr);
  const res = authed(
    "POST",
    `${BASE}/fares/estimate`,
    { pickup, destination },
    rider,
    corr,
  );
  check(res, { "fare 201": (r) => r.status === 201 });
  if (res.status !== 201) {
    return null;
  }
  return { id: JSON.parse(res.body).fareEstimateId, pickup, destination };
}

/** Books a ride and hands it to the lifecycle worker to settle and advance. */
async function bookRide(rider, corr) {
  const estimate = estimateFare(rider, corr);
  if (!estimate) {
    return;
  }
  const created = authed(
    "POST",
    `${BASE}/rides`,
    {
      fareEstimateId: estimate.id,
      paymentMethodId: "pm_1001",
      pickup: estimate.pickup,
      destination: estimate.destination,
    },
    rider,
    corr,
  );
  check(created, { "ride 201": (r) => r.status === 201 });
  if (created.status !== 201) {
    return;
  }
  const now = Date.now();
  await journal.schedule("matching", {
    rideId: JSON.parse(created.body).rideId,
    rider,
    key: corr,
    dueAt: now + 1500,
    expiresAt: now + MATCH_GIVE_UP_MS,
  });
}

function pickFlow(corr) {
  const u = unit("mix", corr);
  let acc = 0;
  for (const [name, weight] of RIDER_MIX) {
    acc += weight;
    if (u < acc) {
      return name;
    }
  }
  return RIDER_MIX[RIDER_MIX.length - 1][0];
}

export async function riderFlow(data) {
  const corr = corrFor("rider");
  const rider = pickRider(data, corr, (await activeWindow(data)).riders);
  switch (pickFlow(corr)) {
    case "rideRequest":
      await bookRide(rider, corr);
      return;
    case "fareEstimate":
      estimateFare(rider, corr);
      return;
    case "paymentAuthorization": {
      const estimate = estimateFare(rider, corr);
      if (estimate) {
        const res = authed(
          "POST",
          `${BASE}/payments/authorize`,
          { paymentMethodId: "pm_1001", fareEstimateId: estimate.id },
          rider,
          corr,
        );
        check(res, { "authorize 200": (r) => r.status === 200 });
      }
      return;
    }
    default: {
      const res = authed(
        "PUT",
        `${BASE}/passengers/me`,
        { displayName: rider.name, phoneNumber: rider.phone },
        rider,
        corr,
      );
      check(res, { "profile 200": (r) => r.status === 200 });
    }
  }
}

/**
 * New-user cohort. Registration and login are live traffic in their own right
 * rather than a fixture built once in setup: a real city gains accounts all
 * day, and identity-service should be carrying that load continuously.
 */
export async function signupFlow() {
  const corr = corrFor("signup");
  // Offset past the starting roster so a new account cannot be handed the same
  // generated name as a pool rider.
  const index = RIDER_CEILING + exec.scenario.iterationInTest;
  const rider = onboardRider(
    `new-${exec.scenario.iterationInTest}-${Date.now()}`,
    index,
  );
  if (!rider) {
    check(rider, { "signup onboarded": (r) => r !== null });
    return;
  }
  // A first session is mostly price-checking; roughly half of new accounts
  // book on the same visit.
  if (unit("firstride", corr) < 0.5) {
    await bookRide(rider, corr);
  } else {
    estimateFare(rider, corr);
  }
}

export async function telemetryFlow(data) {
  const i = exec.scenario.iterationInTest;
  // Only the active fleet reports position. Parked drivers going stale in the
  // index is the point: it is what keeps them out of the nearby search.
  const driver = data.drivers[i % (await activeWindow(data)).drivers];
  // Positions drift through the service area so the nearby search sees a fleet
  // that moves rather than a static grid.
  const res = pingDriver(driver, i);
  check(res, { "location 202": (r) => r.status === 202 });
}

/** Churn within the active fleet: drivers taking breaks, not leaving. */
export async function shiftFlow(data) {
  const corr = corrFor("shift");
  const active = (await activeWindow(data)).drivers;
  const driver = data.drivers[Math.floor(unit("driver", corr) * active)];
  const availability =
    unit("online", corr) < ONLINE_RATE ? "available" : "unavailable";
  const res = authed(
    "PATCH",
    `${BASE}/drivers/me/availability`,
    { availability },
    driver,
    corr,
  );
  check(res, { "availability 200": (r) => r.status === 200 });
}

/**
 * Walks the fleet toward the driver slider, one driver per iteration.
 *
 * The applied count lives in Redis rather than in a VU global because nothing in
 * k6 outlives a VU, and it is what stops the worker re-issuing the same shift
 * change every iteration. Moving one driver at a time means a big slider change
 * lands over a few seconds, which also keeps a sudden fleet expansion from
 * arriving as one burst of availability writes.
 */
export async function rosterFlow(data) {
  const target = (await activeWindow(data)).drivers;
  const applied = Math.max(
    0,
    Math.min(data.drivers.length, await roster.appliedDrivers(target)),
  );
  if (applied === target) {
    return;
  }
  const growing = applied < target;
  const index = growing ? applied : applied - 1;
  const driver = data.drivers[index];
  const res = authed(
    "PATCH",
    `${BASE}/drivers/me/availability`,
    { availability: growing ? "available" : "unavailable" },
    driver,
  );
  if (res.status !== 200) {
    return; // Leave the applied count alone; the next iteration retries.
  }
  if (growing) {
    // A driver with no fresh position is invisible to the nearby search, so a
    // driver coming on shift needs one before the next request looks for them.
    pingDriver(driver, index);
  }
  await roster.setAppliedDrivers(growing ? applied + 1 : applied - 1);
  rosterShifts.add(1);
}

/**
 * Settles a ride the scripted path could not advance, by whichever route its
 * state still allows: cancelling clears `requested` and `accepted`, completing
 * clears `started`.
 *
 * Abandoning the journal entry instead is not an option. driver-service holds a
 * reservation from the match until the ride reaches a terminal state, and it has
 * no lease and no sweeper, so a ride left in `accepted` or `started` takes its
 * driver out of the fleet permanently. `/admin/rides` lists only the newest 100,
 * which at any real booking rate is a few minutes of history, so such a ride
 * also drops out of reach of the start-up sweep long before anyone sees it. One
 * dropped entry per minute is a fleet that has quietly halved by the end of a
 * long run, showing up only as a rising share of unmatched requests.
 */
export const lifecycleFlow = createLifecycle({
  journal,
  driverFor,
  ridesForced,
  ridesStranded,
});

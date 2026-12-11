import { adminGet, benchHost, fetchJson } from "./admin-api.mjs";
import { singleFlight } from "../src/api.js";
const DOMAIN = [
  "api-gateway",
  "identity-service",
  "passenger-service",
  "driver-service",
  "location-service",
  "fare-service",
  "ride-service",
  "matching-service",
  "payment-service",
  "notification-service",
  "promo-service",
];

const ACTIVITY_QUERY =
  'sum by (service) (rate({__name__=~"refmsbench_(http_server_requests|grpc_server_requests|grpc_client_requests|broker_messages_published|broker_messages_consumed)_total"}[1m]))';
const UP_QUERY = "sum by (service) (refmsbench_up)";
const ERR_QUERY = "sum by (service) (rate(refmsbench_errors_total[5m]))";
function promMap(body) {
  const out = {};
  const rows = body && body.data && body.data.result;
  for (const row of rows) {
    const name = row.metric && row.metric.service;
    const raw = row.value && row.value[1];
    if (!name) {
      continue;
    }
    const n = Number(raw);
    out[name] = Number.isFinite(n) ? n : 0;
  }
  return out;
}

async function promQuery(expr) {
  const url = `http://${benchHost()}:9090/api/v1/query?query=${encodeURIComponent(expr)}`;
  const res = await fetchJson(url);
  if (
    !res.ok ||
    res.body?.status !== "success" ||
    !Array.isArray(res.body.data?.result)
  ) {
    return {
      map: {},
      error:
        res.status === 0 ? "Prometheus unreachable" : "Prometheus query failed",
    };
  }
  return { map: promMap(res.body), error: null };
}

export async function heatmap(composeServices) {
  const rows = Array.isArray(composeServices) ? composeServices : [];
  const stateBy = {};
  for (const row of rows) {
    if (row && row.service) {
      stateBy[row.service] = String(row.state || "").toLowerCase();
    }
  }
  const [activity, up, errors] = await Promise.all([
    promQuery(ACTIVITY_QUERY),
    promQuery(UP_QUERY),
    promQuery(ERR_QUERY),
  ]);
  const promError = activity.error || up.error || errors.error || "";
  let max = 0;
  const cells = DOMAIN.map((service) => {
    const rps = activity.map[service] || 0;
    if (rps > max) {
      max = rps;
    }
    const running = stateBy[service] === "running";
    const metricUp = (up.map[service] || 0) > 0;
    return {
      service,
      state: stateBy[service] || "absent",
      up: running || metricUp,
      rps,
      errors: errors.map[service] || 0,
    };
  });
  for (const cell of cells) {
    const t = max <= 0 ? 0 : Math.log1p(cell.rps) / Math.log1p(max);
    cell.intensity = cell.up ? t : 0;
  }
  return {
    generatedAt: new Date().toISOString(),
    error: promError,
    maxRps: max,
    cells,
  };
}

function adminRows(response, key) {
  if (!response.ok)
    throw new Error(
      response.status === 0
        ? "gateway unreachable"
        : `admin APIs HTTP ${response.status}`,
    );
  const rows = response.body?.[key];
  if (
    !Array.isArray(rows) ||
    rows.some((row) => !row || typeof row !== "object")
  )
    throw new Error(`invalid admin ${key} response`);
  return rows;
}

function listView(key, build) {
  try {
    return { [key]: build(), error: "" };
  } catch (error) {
    return { [key]: [], error: error.message };
  }
}

// One City response uses one read of each admin API, shared by concurrent callers.
export const city = singleFlight(async () => {
  const generatedAt = new Date().toISOString();
  try {
    const [passengers, rides, drivers] = await Promise.all([
      adminGet("/admin/passengers"),
      adminGet("/admin/rides"),
      adminGet("/admin/drivers"),
    ]);
    const now = Date.now();
    return {
      generatedAt,
      riders: listView("riders", () =>
        riderRows(
          adminRows(passengers, "passengers"),
          adminRows(rides, "rides"),
          now,
        ),
      ),
      drivers: listView("drivers", () =>
        driverRows(
          adminRows(drivers, "drivers"),
          adminRows(rides, "rides"),
          now,
        ),
      ),
    };
  } catch (error) {
    return {
      generatedAt,
      riders: { riders: [], error: error.message },
      drivers: { drivers: [], error: error.message },
    };
  }
});

export function riderRows(profiles, rides, now) {
  const profileBy = new Map(profiles.map((p) => [p.passengerId, p]));
  const byPassenger = groupRides(rides, "passengerId");
  const ids = new Set([...profileBy.keys(), ...byPassenger.keys()]);
  const list = [];
  for (const passengerId of ids) {
    const profile = profileBy.get(passengerId) || {};
    const ride = pickRide(byPassenger.get(passengerId) || []);
    const clock = clocks(ride, now);
    list.push({
      passengerId,
      displayName: profile.displayName || "",
      profileStatus: profile.status || "",
      phase: ride ? phaseOf(ride.status) : "idle",
      rideId: ride ? ride.rideId : "",
      rideStatus: ride ? ride.status : "",
      paymentStatus: ride ? ride.paymentStatus || "" : "",
      driverId: ride && ride.driverId ? ride.driverId : "",
      waitMs: clock.waitMs,
      tripMs: clock.tripMs,
      stale: clock.stale,
      live: Boolean(ride && LIVE.has(ride.status) && !clock.stale),
    });
  }
  const rank = {
    matching: 0,
    assigned: 1,
    "on trip": 2,
    idle: 3,
    "no match": 4,
    cancelled: 5,
    completed: 6,
  };
  list.sort((a, b) => {
    const d = (rank[a.phase] ?? 9) - (rank[b.phase] ?? 9);
    if (d !== 0) {
      return d;
    }
    return String(a.passengerId).localeCompare(String(b.passengerId));
  });
  return list;
}

const DRIVER_LIVE = new Set(["reserved", "on_ride"]);
const DRIVER_RANK = { on_ride: 0, reserved: 1, available: 2, unavailable: 3 };

export function driverRows(roster, rides, now) {
  const byDriver = groupRides(rides, "driverId");
  const list = roster.map((d) => {
    const ride = pickRide(byDriver.get(d.driverId) || []);
    const clock = clocks(ride, now);
    const availability = d.availability || "";
    return {
      driverId: d.driverId,
      displayName: d.displayName || "",
      availability,
      desiredAvailability: d.desiredAvailability || "",
      rideId: d.rideId || (ride && ride.rideId) || "",
      reservationId: d.reservationId || "",
      rideStatus: ride ? ride.status : "",
      phase:
        ride && DRIVER_LIVE.has(availability)
          ? phaseOf(ride.status)
          : availability || "idle",
      waitMs: clock.waitMs,
      tripMs: clock.tripMs,
      stale: clock.stale,
      live: DRIVER_LIVE.has(availability),
    };
  });
  list.sort((a, b) => {
    const d =
      (DRIVER_RANK[a.availability] ?? 9) - (DRIVER_RANK[b.availability] ?? 9);
    if (d !== 0) {
      return d;
    }
    return String(a.driverId).localeCompare(String(b.driverId));
  });
  return list;
}

const LIVE = new Set(["requested", "accepted", "started"]);
const PHASE = {
  requested: "matching",
  accepted: "assigned",
  started: "on trip",
  matching_failed: "no match",
};
const staleMinutes = Number(process.env.STALE_RIDE_MINUTES || 60);
const STALE_MS =
  (Number.isFinite(staleMinutes) && staleMinutes > 0 ? staleMinutes : 60) *
  60000;

function phaseOf(status) {
  return PHASE[status] || status || "idle";
}

// Missing service timestamps stay unknown; display age never changes domain state.
function clocks(ride, now) {
  const started = ride?.status === "started";
  const active = LIVE.has(ride?.status);
  const timestamp = Date.parse(started ? ride?.startedAt : ride?.createdAt);
  const elapsed =
    active && Number.isFinite(timestamp) ? Math.max(0, now - timestamp) : null;
  return {
    waitMs: started ? null : elapsed,
    tripMs: started ? elapsed : null,
    stale: elapsed !== null && elapsed > STALE_MS,
  };
}

function pickRide(rides) {
  return rides.find((ride) => LIVE.has(ride.status)) || rides[0] || null;
}

function groupRides(rides, key) {
  const index = new Map();
  for (const ride of rides) {
    const id = ride[key];
    if (!id) continue;
    if (!index.has(id)) index.set(id, []);
    index.get(id).push(ride);
  }
  return index;
}

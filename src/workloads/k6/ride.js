import http from "k6/http";
import { sleep } from "k6";
import { check, generatorFailure } from "./checked.js";
import exec from "k6/execution";
import { matchSettleTimeoutSeconds, matchSettlePollSeconds } from "./timings.js";
import { pickup, destination, driverPing, tripMeters } from "./geography.js";
import { PICKUP_SECONDS, secondsForMeters, triangular } from "./ride-model.mjs";
import { SEED, seededUnit } from "./seed.js";

export const BASE = __ENV.BASE_URL || "http://api-gateway:8080";
export const RUN_ID = __ENV.RUN_ID || "";
export { SEED, seededUnit };

const PASSWORD = "correct-horse-battery";
const PICKUP_SALT = "pickup:";

function domainStartMs() {
  return Date.parse(__ENV.DOMAIN_START_AT || "2026-01-01T00:00:00Z");
}

function domainIsoSeconds(offsetSeconds) {
  return new Date(domainStartMs() + Math.round(offsetSeconds * 1000)).toISOString();
}

// S06 draws start-versus-cancel straight from the correlation id, which nothing
// else in that scenario consumes; the derivation is part of the public workload contract.
export function seededCancel(corr, cancelRate) {
  return seededUnit("", corr) < cancelRate;
}

/**
 * Per-ride schedule on the domain clock.
 *
 * Every scenario used to settle its rides at a flat +10 and +30 minutes:
 * one pickup wait and one trip duration for the whole run, so a scored trace
 * carried no distribution of either, and the fixed 8200 m completion distance
 * contradicted the distance the ride had just been quoted for. Both now follow
 * the ride model, and the distance is the one the estimate used, so a settled
 * ride is internally consistent.
 *
 * Requests are placed one domain second apart so that no two rides in a run
 * claim the same instant. The offsets are a schedule, not a claim about how long
 * the run took: scored domain time is scripted from the seed, which is what lets
 * the oracle re-derive it.
 */
function pickupSeconds(key) {
  return triangular(
    seededUnit(PICKUP_SALT, key),
    PICKUP_SECONDS[0],
    PICKUP_SECONDS[1],
    PICKUP_SECONDS[2]
  );
}

/**
 * When a ride identified by `key` reaches pickup and drop-off, given the
 * distance it was quoted for. `requestedAtSeconds` places the request itself on
 * the domain clock; callers that know their iteration pass it so that no two
 * rides claim the same instant.
 */
export function rideSchedule(key, meters, requestedAtSeconds = 0) {
  const wait = pickupSeconds(key);
  return {
    startedAt: domainIsoSeconds(requestedAtSeconds + wait),
    completedAt: domainIsoSeconds(requestedAtSeconds + wait + secondsForMeters(meters)),
  };
}

/**
 * Schedule for a ride settled by the same iteration that requested it, which is
 * every scored scenario except S08: the iteration index is both the ride's
 * identity and its place on the domain clock.
 */
export function tripSchedule(trip) {
  return rideSchedule(trip.index, trip.meters, trip.index);
}

/**
 * Location schedule, in synthetic milliseconds after domainStartAt.
 * k6 restarts iterationInTest at each phase. Reserve 1..1000 for warm-up
 * (at most 751 arrivals), then 1001..44999 for measurement (at most 22501).
 * A strictly increasing schedule keeps the fixture fleet within 60 seconds
 * of the latest sample. Out-of-order delivery is handled by Redis as before.
 */
export function pingObservedIso(iteration, phase = exec.scenario.name) {
  const warm = /^(warmup)(?:_loc|_location)?$/.test(phase);
  const scored = /^(scored)(?:_loc|_location)?$/.test(phase);
  const offset = (warm ? 1 : 1001) + iteration;
  if ((!warm && !scored) || !Number.isSafeInteger(iteration) || iteration < 0 ||
      (warm && offset > 1000) || offset >= 45000) {
    generatorFailure("location iteration outside the synthetic clock");
  }
  return new Date(domainStartMs() + offset).toISOString();
}

function accountEmail(scenario, seed, role, index) {
  const suffix = index === undefined ? "" : `-${String(index + 1).padStart(2, "0")}`;
  return `${role}-${scenario}-${seed}${suffix}@example.com`;
}

function loginAccount(email, role, expectedId) {
  const headers = { "Content-Type": "application/json", "X-RefMSBench-Run-Id": RUN_ID };
  const login = http.post(`${BASE}/auth/login`, JSON.stringify({ email, password: PASSWORD }), { headers });
  const body = JSON.parse(login.body || "{}");
  if (login.status !== 200 || !body.accessToken || !body.user || body.user.role !== role ||
      (expectedId && body.user.userId !== expectedId)) {
    throw new Error(`unexpected ${role} login response: HTTP ${login.status}`);
  }
  return body.accessToken;
}

function registerAndLogin(email, role) {
  const headers = { "Content-Type": "application/json", "X-RefMSBench-Run-Id": RUN_ID };
  const saved = http.post(`${BASE}/auth/register`, JSON.stringify({ email, password: PASSWORD, role }), { headers });
  if (saved.status !== 201) throw new Error(`unexpected ${role} registration response: HTTP ${saved.status}`);
  return loginAccount(email, role, JSON.parse(saved.body).userId);
}

export function reporterAccount(index) {
  const suffix = String(index + 1).padStart(4, "0");
  return { id: "drv_reporter" + suffix, email: "reporter-" + suffix + "@refmsbench.local" };
}

function provisionPassenger(token, index = 0) {
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "X-RefMSBench-Run-Id": RUN_ID,
  };
  const res = http.put(
    `${BASE}/passengers/me`,
    JSON.stringify({
      displayName: `k6 rider ${index + 1}`,
      phoneNumber: `+1555555${String(100 + index).padStart(4, "0")}`,
      defaultPaymentMethodId: "pm_1001",
    }),
    { headers }
  );
  if (res.status !== 200) throw new Error(`provision passenger failed: ${res.status} ${res.body}`);
}

// Passenger registration is part of setup. S03–S07 use matched identity
// and driver fixtures for every reporter, without an extra HTTP dependency.
export const COHORT_PASSENGERS = Number(__ENV.COHORT_PASSENGERS || 12);
export const COHORT_DRIVERS = Number(__ENV.COHORT_DRIVERS || 4);

export function registerCohort(
  scenario,
  seed,
  { passengers = 0, drivers = 0, provision = true } = {}
) {
  const cohort = { passengers: [], drivers: [], emails: {} };
  for (let i = 0; i < passengers; i++) {
    const email = accountEmail(scenario, seed, "rider", i);
    const token = registerAndLogin(email, "passenger");
    // The narrow slice profiles (S01, S02) do not start passenger-service at
    // all, so asking for a profile there is a 503 rather than a missing row.
    if (provision) provisionPassenger(token, i);
    cohort.passengers.push(token);
    if (i === 0) cohort.emails.passenger = email;
  }
  for (let i = 0; i < drivers; i++) {
    const { id, email } = reporterAccount(i);
    cohort.drivers.push(loginAccount(email, "driver", id));
    if (i === 0) cohort.emails.driver = email;
  }
  // First of each kind, for the flows that only ever need one.
  cohort.passenger = cohort.passengers[0];
  cohort.driver = cohort.drivers[0];
  return cohort;
}

export function registerPair(scenario, seed) {
  const pEmail = accountEmail(scenario, seed, "rider");
  const dEmail = accountEmail(scenario, seed, "driver");
  const passenger = registerAndLogin(pEmail, "passenger");
  const driver = registerAndLogin(dEmail, "driver");
  provisionPassenger(passenger);
  return {
    passenger,
    driver,
    passengers: [passenger],
    drivers: [driver],
    emails: { passenger: pEmail, driver: dEmail },
  };
}

// Round-robin over the cohort. Which account acts is a property of the arrival,
// not of the seed, so the iteration index picks it.
export function passengerFor(data, iteration) {
  const pool = data.passengers || [data.passenger];
  return pool[iteration % pool.length];
}

export function driverFor(data, iteration) {
  const pool = data.drivers || [data.driver];
  return pool[iteration % pool.length];
}

// Which member of the cohort acted, so its reported position can be its own.
export function driverSlot(data, iteration) {
  const pool = data.drivers || [data.driver];
  return iteration % pool.length;
}

// Re-hit identity at drain so setup-only auth spans are not the oldest traces
// of a long scored run (Jaeger first-page limit).
export function refreshIdentity(data) {
  const headers = { "Content-Type": "application/json", "X-RefMSBench-Run-Id": RUN_ID };
  const emails = (data && data.emails) || {};
  for (const email of [emails.passenger, emails.driver]) {
    if (!email) continue;
    http.post(`${BASE}/auth/login`, JSON.stringify({ email, password: PASSWORD }), { headers });
  }
}

export function jsonHeaders(token, corr) {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "X-RefMSBench-Run-Id": RUN_ID,
    "X-Correlation-Id": corr,
  };
}

function tripIndex() {
  // setup()/teardown() are not a VU: k6 refuses exec.scenario there (S08 primeTopology).
  try {
    return exec.scenario.iterationInTest;
  } catch (_) {
    return 0;
  }
}

export function authorizeOwnedEstimate(headers, client = http) {
  const i = tripIndex();
  const fare = client.post(
    `${BASE}/fares/estimate`,
    JSON.stringify({
      pickup: pickup(i),
      destination: destination(i),
    }),
    { headers }
  );
  if (fare.status !== 201) {
    check(fare, { "authorize 200": () => false });
    return fare;
  }
  const res = client.post(
    `${BASE}/payments/authorize`,
    JSON.stringify({
      paymentMethodId: "pm_1001",
      fareEstimateId: JSON.parse(fare.body).fareEstimateId,
    }),
    { headers }
  );
  check(res, { "authorize 200": (r) => r.status === 200 });
  return res;
}

export function estimateAndCreate(headers, i = tripIndex()) {
  const fare = http.post(
    `${BASE}/fares/estimate`,
    JSON.stringify({
      pickup: pickup(i),
      destination: destination(i),
    }),
    { headers }
  );
  // trip carries the index and distance the fare was quoted for, so a caller
  // that later settles the ride reports the journey it actually sold.
  const trip = { index: i, meters: tripMeters(i) };
  if (fare.status !== 201) return { fare, created: null, rideId: null, trip };
  const created = http.post(
    `${BASE}/rides`,
    JSON.stringify({
      fareEstimateId: JSON.parse(fare.body).fareEstimateId,
      paymentMethodId: "pm_1001",
      pickup: pickup(i),
      destination: destination(i),
    }),
    { headers }
  );
  const rideId = created.status === 201 ? JSON.parse(created.body).rideId : null;
  return { fare, created, rideId, trip };
}

export function waitMatched(headers, rideId) {
  const attempts = Math.ceil(matchSettleTimeoutSeconds / matchSettlePollSeconds);
  for (let i = 0; i < attempts; i++) {
    const got = http.get(`${BASE}/rides/${rideId}`, { headers });
    if (got.status === 200) {
      const st = JSON.parse(got.body).status;
      if (st === "accepted" || st === "matching_failed") return st;
    }
    sleep(matchSettlePollSeconds);
  }
  return null;
}

/**
 * One driver telemetry ping. Every scenario posts the identical body, so they
 * share this rather than each restating it — three of them had already drifted
 * onto their own hardcoded `observedAt`.
 */
export function postLocation(data, corr) {
  const i = exec.scenario.iterationInTest;
  return http.post(
    `${BASE}/drivers/location`,
    JSON.stringify({
      ...driverPing(driverSlot(data, i), i),
      observedAt: pingObservedIso(i),
    }),
    { headers: jsonHeaders(driverFor(data, i), corr) }
  );
}

// Completion accepts an asynchronous confirmation; verify its promised terminal state.
export function waitPaymentTerminal(headers, rideId) {
  for (let i = 0; i < 80; i++) {
    const response = http.get(`${BASE}/rides/${rideId}`, { headers });
    if (response.status === 200) {
      const status = JSON.parse(response.body).paymentStatus;
      if (status === "confirmed" || status === "failed") return status;
    }
    sleep(0.25);
  }
  return "pending";
}

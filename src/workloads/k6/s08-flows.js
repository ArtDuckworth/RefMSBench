import { check } from "./checked.js";
import exec from "k6/execution";
import http from "k6/http";
import crypto from "k6/crypto";
import {
  BASE,
  SEED,
  authorizeOwnedEstimate,
  estimateAndCreate,
  rideSchedule,
  seededUnit,
  waitMatched,
} from "./ride.js";

import { pickup, destination } from "./geography.js";

const UINT32 = 4294967296;

// Fixed workload weights account for start/complete dependency costs; realized
// outcomes also depend on candidate selection, timing and queue availability.
// Location traffic runs independently in s08.js.
import { flowForUnit, CANCEL_RATE } from "./s08-policy.mjs";
export { FLOW_MIX, CANCEL_RATE } from "./s08-policy.mjs";

// Salts the cancel draw away from the flow-selection draw, which already
// consumed sha256(seed:corr). The digest layout is part of the public workload contract.
export const CANCEL_SALT = "cancel:";

export function pickFlow(corr) {
  const digest = crypto.sha256(`${SEED}:${corr}`, "hex");
  const h = parseInt(digest.substring(0, 8), 16) / UINT32;
  return flowForUnit(h);
}

export async function runIndependent(executed, passenger, driver, queues) {
  switch (executed) {
    case "fareEstimate":
      fareEstimate(passenger);
      break;
    case "paymentAuthorization":
      authorizeEstimate(passenger);
      break;
    case "passengerProfile":
      updatePassengerProfile(passenger);
      break;
    case "driverAvailability":
      updateDriverAvailability(driver);
      break;
    case "rideRequest":
      await requestRide(passenger, queues);
      break;
  }
}

export function fareEstimate(headers) {
  const res = http.post(
    `${BASE}/fares/estimate`,
    JSON.stringify({
      pickup: pickup(exec.scenario.iterationInTest),
      destination: destination(exec.scenario.iterationInTest),
    }),
    { headers }
  );
  check(res, { "fare 201": (r) => r.status === 201 });
}

export function authorizeEstimate(headers) {
  authorizeOwnedEstimate(headers);
}

export function updatePassengerProfile(headers) {
  const put = http.put(
    `${BASE}/passengers/me`,
    JSON.stringify({ displayName: "Ada Rider", phoneNumber: "+15550101010" }),
    { headers }
  );
  check(put, { "profile put 200": (r) => r.status === 200 });
  const got = http.get(`${BASE}/passengers/me`, { headers });
  check(got, { "profile get 200": (r) => r.status === 200 });
}

export function updateDriverAvailability(headers) {
  // A shift is two transitions, not one. Only ever sending "available" left the
  // unavailable branch of driver-service outside every scored run, including the
  // case that matters most there: a driver who asks to go off shift while
  // holding a reservation keeps serving the ride and records the wish as a
  // desired state. Coming straight back on leaves the matchable fleet unchanged,
  // so the pair costs the scenario nothing.
  const off = http.patch(
    `${BASE}/drivers/me/availability`,
    JSON.stringify({ availability: "unavailable" }),
    { headers }
  );
  check(off, { "availability off 200": (r) => r.status === 200 });
  const on = http.patch(
    `${BASE}/drivers/me/availability`,
    JSON.stringify({ availability: "available" }),
    { headers }
  );
  check(on, { "availability 200": (r) => r.status === 200 });
  const got = http.get(`${BASE}/drivers/me`, { headers });
  check(got, { "driver get 200": (r) => r.status === 200 });
}

export async function requestRide(passenger, queues) {
  const { fare, created, rideId, trip } = estimateAndCreate(passenger);
  check(fare, { "ride fare 201": (r) => r.status === 201 });
  if (!rideId) {
    check(created, { "ride 201": (r) => r && r.status === 201 });
    return;
  }
  check(created, { "ride 201": (r) => r.status === 201 });
  const matched = waitMatched(passenger, rideId);
  check({ matched }, { "matching settled": (v) => v.matched === "accepted" || v.matched === "matching_failed" });
  if (matched === "accepted") await queues.push("accepted", rideId, trip.meters);
}

export async function tryLifecycle(passenger, driver, corr, queues) {
  const started_ = await queues.pop("started");
  if (started_) {
    const completed = http.patch(
      `${BASE}/rides/${started_.rideId}/complete`,
      JSON.stringify({
        completedAt: rideSchedule(started_.rideId, started_.meters).completedAt,
        distanceMeters: started_.meters,
      }),
      { headers: driver }
    );
    check(completed, { "complete 200": (r) => r.status === 200 });
    if (completed.status === 200) await queues.push("completed", started_.rideId, started_.meters);
    return true;
  }
  const accepted = await queues.pop("accepted");
  if (!accepted) return false;
  if (seededUnit(CANCEL_SALT, corr) < CANCEL_RATE) {
    const cancelled = http.patch(
      `${BASE}/rides/${accepted.rideId}/cancel`,
      JSON.stringify({ reason: "passenger_cancelled" }),
      { headers: passenger }
    );
    check(cancelled, { "cancel 200": (r) => r.status === 200 });
    return true;
  }
  const start = http.patch(
    `${BASE}/rides/${accepted.rideId}/start`,
    JSON.stringify({ startedAt: rideSchedule(accepted.rideId, accepted.meters).startedAt }),
    { headers: driver }
  );
  check(start, { "start 200": (r) => r.status === 200 });
  if (start.status === 200) await queues.push("started", accepted.rideId, accepted.meters);
  return true;
}

export async function tryRating(passenger, queues) {
  const completed = await queues.pop("completed");
  if (!completed) return false;
  const rated = http.post(
    `${BASE}/rides/${completed.rideId}/rating`,
    JSON.stringify({ score: 5, comment: "Great ride." }),
    { headers: passenger }
  );
  check(rated, { "rating 201": (r) => r.status === 201 });
  return true;
}

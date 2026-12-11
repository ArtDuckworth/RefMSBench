// Run on a freshly seeded stack. All business requests enter through the gateway.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const base = process.env.BASE_URL || "http://api-gateway:8080";
const runId = "smoke-" + randomUUID();

async function request(method, path, status, token, body) {
  const response = await fetch(new URL(path, base), {
    method,
    headers: {
      "content-type": "application/json",
      "x-refmsbench-run-id": runId,
      "x-correlation-id": runId + "-" + randomUUID(),
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, status, `${method} ${path} returned ${response.status}, expected ${status}`);
  return response.json();
}

async function waitForMatch(path, token) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const ride = await request("GET", path, 200, token);
    if (ride.status === "accepted") return ride;
    assert.equal(ride.status, "requested", `Matching ended with ${ride.status}`);
    await delay(250);
  }
  throw new Error("Ride was still awaiting assignment after 45 seconds");
}

const login = await request("POST", "/auth/login", 200, null, {
  email: "passenger@refmsbench.local", password: "correct-horse-battery",
});
const token = login.accessToken;
assert.ok(token);
const profile = await request("GET", "/passengers/me", 200, token);
assert.equal(profile.passengerId, "psg_1001");
const route = {
  pickup: { latitude: 50.4501, longitude: 30.5234 },
  destination: { latitude: 50.5126, longitude: 30.5853 },
};
const fare = await request("POST", "/fares/estimate", 201, token, route);
const payment = { fareEstimateId: fare.fareEstimateId, paymentMethodId: profile.defaultPaymentMethodId };
const authorization = await request("POST", "/payments/authorize", 200, token, payment);
assert.equal(authorization.amountCents, fare.amountCents);
assert.equal(authorization.status, "authorized");
const ride = await request("POST", "/rides", 201, token, { ...route, ...payment });
const path = "/rides/" + encodeURIComponent(ride.rideId);
const matched = await waitForMatch(path, token);
assert.ok(matched.driverId);
const cancelled = await request("PATCH", path + "/cancel", 200, token, { reason: "smoke" });
assert.equal(cancelled.status, "cancelled");
console.log(`Seeded passenger, fare, authorization, driver assignment and cancellation passed (${runId})`);

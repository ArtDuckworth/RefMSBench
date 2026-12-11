import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createAdminServer, simulateOffer, createPublicServer, resetNotificationState, seedOpenOffer, rememberNotification, assertOfferRates } from "../src/main.js";
import { setPublishOfferResult } from "../src/offers.js";

const s05 = { OFFER_ACCEPT_RATE: "0.5", OFFER_DECLINE_RATE: "0.3", SIMULATION_SEED: "1005" };

test("offer outcome depends only on seed and command id", () => {
  const first = simulateOffer("cmd_offer_abc", s05);
  for (let i = 0; i < 100; i++) {
    assert.equal(simulateOffer("cmd_offer_abc", s05), first);
  }
});

test("offer outcome changes with the seed", () => {
  const outcomes = new Set();
  for (const seed of ["1005", "1105", "1205", "1305", "1405"]) {
    outcomes.add(simulateOffer("cmd_offer_abc", { ...s05, SIMULATION_SEED: seed }));
  }
  assert.ok(outcomes.size > 1, "a different seed must be able to change the outcome");
});

test("offer outcomes follow the configured S05 distribution", () => {
  const tally = { accepted: 0, declined: 0, timeout: 0 };
  const n = 20000;
  for (let i = 0; i < n; i++) tally[simulateOffer(`cmd_offer_${i}`, s05)] += 1;
  assert.ok(Math.abs(tally.accepted / n - 0.5) < 0.02, `accepted ${tally.accepted / n}`);
  assert.ok(Math.abs(tally.declined / n - 0.3) < 0.02, `declined ${tally.declined / n}`);
  assert.ok(Math.abs(tally.timeout / n - 0.2) < 0.02, `timeout ${tally.timeout / n}`);
});

test("S04 accepts every offer", () => {
  const env = { OFFER_ACCEPT_RATE: "1", OFFER_DECLINE_RATE: "0", SIMULATION_SEED: "1004" };
  for (let i = 0; i < 1000; i++) assert.equal(simulateOffer(`cmd_offer_${i}`, env), "accepted");
});

test("offer rates must sum to one when timeout is set", () => {
  assert.doesNotThrow(() => assertOfferRates({ OFFER_ACCEPT_RATE: "0.5", OFFER_DECLINE_RATE: "0.3", OFFER_TIMEOUT_RATE: "0.2" }));
  assert.doesNotThrow(() => assertOfferRates({ OFFER_ACCEPT_RATE: "1", OFFER_DECLINE_RATE: "0" }));
  assert.throws(
    () => assertOfferRates({ OFFER_ACCEPT_RATE: "0.5", OFFER_DECLINE_RATE: "0.3", OFFER_TIMEOUT_RATE: "0.1" }),
    /sum to 1/
  );
});

function withServer(fn) {
  return new Promise((resolve, reject) => {
    const server = createAdminServer("notification-service");
    server.listen(0, async () => {
      try {
        const { port } = server.address();
        await fn(port);
        resolve();
      } catch (err) {
        reject(err);
      } finally {
        server.close();
      }
    });
  });
}

function get(port, path) {
  return new Promise((resolve, reject) => {
    http
      .get({ host: "127.0.0.1", port, path }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      })
      .on("error", reject);
  });
}

test("GET /healthz returns 200", async () => {
  await withServer(async (port) => {
    const res = await get(port, "/healthz");
    assert.equal(res.status, 200);
  });
});

test("GET /readyz returns 200", async () => {
  await withServer(async (port) => {
    const res = await get(port, "/readyz");
    assert.equal(res.status, 200);
  });
});

test("GET /metrics exposes refmsbench_up", async () => {
  await withServer(async (port) => {
    const res = await get(port, "/metrics");
    assert.equal(res.status, 200);
    assert.match(res.body, /refmsbench_up/);
  });
});

test("GET /unknown returns 404", async () => {
  await withServer(async (port) => {
    const res = await get(port, "/unknown");
    assert.equal(res.status, 404);
  });
});

test("client offer HTTP lists and completes a seeded offer", async () => {
  resetNotificationState();
  seedOpenOffer({
    commandId: "cmd_1",
    rideId: "ride_1",
    driverId: "drv_1",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  rememberNotification({ routingKey: "fare.estimated", payload: { fareEstimateId: "fare_1" }, at: "2026-01-01T00:00:00Z" });
  const server = createPublicServer();
  const port = await listen(server);
  try {
    const listed = await get(port, "/offers?driverId=drv_1");
    assert.equal(listed.status, 200);
    assert.equal(JSON.parse(listed.body).offers[0].commandId, "cmd_1");
    const missingDriver = await get(port, "/offers");
    assert.equal(missingDriver.status, 400);
    const other = await get(port, "/offers?driverId=drv_other");
    assert.equal(JSON.parse(other.body).offers.length, 0);
    const bad = await request(port, "POST", "/offers/cmd_1/response", { decision: "maybe" });
    assert.equal(bad.status, 400);
    const stolen = await request(port, "POST", "/offers/cmd_1/response?driverId=drv_other", { decision: "accept" });
    assert.equal(stolen.status, 403);
    const missingCaller = await request(port, "POST", "/offers/cmd_1/response", { decision: "accept" });
    assert.equal(missingCaller.status, 403);
    const ok = await request(port, "POST", "/offers/cmd_1/response?driverId=drv_1", { decision: "accept" });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).result, "accepted");
    const replay = await request(port, "POST", "/offers/cmd_1/response?driverId=drv_1", { decision: "accept" });
    assert.equal(replay.status, 200);
    const conflict = await request(port, "POST", "/offers/cmd_1/response?driverId=drv_1", { decision: "decline" });
    assert.equal(conflict.status, 409);
    const empty = await get(port, "/offers?driverId=drv_1");
    assert.equal(JSON.parse(empty.body).offers.length, 0);
    const history = await get(port, "/notifications");
    assert.equal(history.status, 200);
    assert.equal(JSON.parse(history.body).notifications.length, 1);
  } finally {
    server.close();
    resetNotificationState();
  }
});

test("failed offer result publish restores the claimed offer", async () => {
  resetNotificationState();
  seedOpenOffer({
    commandId: "cmd_restore",
    rideId: "ride_1",
    driverId: "drv_1",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  setPublishOfferResult(async () => {
    throw new Error("broker down");
  });
  const server = createPublicServer();
  const port = await listen(server);
  try {
    const failed = await request(port, "POST", "/offers/cmd_restore/response?driverId=drv_1", { decision: "accept" });
    assert.equal(failed.status, 503);
    const listed = await get(port, "/offers?driverId=drv_1");
    assert.equal(JSON.parse(listed.body).offers[0].commandId, "cmd_restore");
  } finally {
    server.close();
    setPublishOfferResult(async () => {});
    resetNotificationState();
  }
});

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function request(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : "";
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: payload
          ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.on("error", reject);
    req.end(payload);
  });
}

test("oversized offer decisions return 413 and leave the offer actionable", async () => {
  resetNotificationState();
  seedOpenOffer({ commandId: "large", rideId: "r", driverId: "d", expiresAt: new Date(Date.now() + 60000).toISOString() });
  const server = createPublicServer();
  const port = await listen(server);
  try {
    assert.equal((await request(port, "POST", "/offers/large/response?driverId=d", { decision: "x".repeat(1 << 20) })).status, 413);
    assert.equal(JSON.parse((await get(port, "/offers?driverId=d")).body).offers.length, 1);
  } finally { server.close(); resetNotificationState(); }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { city, heatmap, riderRows, driverRows } from "../server/views.mjs";
import { adminGet } from "../server/admin-api.mjs";

test("simultaneous city views share a snapshot and do not hide ride API failure", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const pathname = new URL(url).pathname;
    calls.push(pathname);
    const bodies = {
      "/auth/login": { accessToken: "token-1", expiresInSeconds: 3600 },
      "/admin/passengers": { passengers: [] },
      "/admin/drivers": { drivers: [{ driverId: "one" }] },
    };
    return new Response(
      JSON.stringify(bodies[pathname] || { error: "unavailable" }),
      { status: pathname === "/admin/rides" ? 503 : 200 },
    );
  });
  const [snapshot, same] = await Promise.all([city(), city()]);
  assert.equal(snapshot, same);
  const { riders: r, drivers: d } = snapshot;
  assert.match(r.error, /503/);
  assert.match(d.error, /503/);
  assert.deepEqual(d.drivers, []);
  assert.equal(calls.filter((p) => p === "/auth/login").length, 1);
  assert.equal(calls.filter((p) => p === "/admin/rides").length, 1);
});

test("cached admin session retries once after a rejected token", async (t) => {
  let logins = 0,
    reads = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (new URL(url).pathname === "/auth/login") {
      logins++;
      return new Response(
        JSON.stringify({ accessToken: "token-2", expiresInSeconds: 3600 }),
      );
    }
    reads++;
    return new Response("{}", {
      status: options.headers.authorization === "Bearer token-2" ? 200 : 401,
    });
  });
  assert.equal((await adminGet("/admin/drivers")).ok, true);
  assert.equal(logins, 1);
  assert.equal(reads, 2);
});

test("a malformed admin list remains an error while the other City list is usable", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    const bodies = {
      "/admin/passengers": { passengers: {} },
      "/admin/rides": { rides: [] },
      "/admin/drivers": {
        drivers: [{ driverId: "one", availability: "available" }],
      },
    };
    return new Response(JSON.stringify(bodies[new URL(url).pathname]));
  });
  const view = await city();
  assert.match(view.riders.error, /invalid admin passengers/);
  assert.deepEqual(view.riders.riders, []);
  assert.equal(view.drivers.error, "");
  assert.equal(view.drivers.drivers[0].driverId, "one");
});

test("ride clocks use service timestamps without retaining invented first-seen state", () => {
  const now = Date.parse("2026-11-09T12:00:00Z");
  const rides = [
    { rideId: "missing", passengerId: "one", status: "requested" },
    {
      rideId: "old",
      passengerId: "two",
      status: "accepted",
      createdAt: "2026-11-09T10:00:00Z",
    },
    {
      rideId: "trip",
      passengerId: "three",
      driverId: "driver",
      status: "started",
      startedAt: "2026-11-09T11:59:00Z",
    },
    {
      rideId: "done",
      passengerId: "four",
      status: "completed",
      createdAt: "2026-11-09T10:00:00Z",
    },
  ];
  const before = structuredClone(rides);
  const rows = riderRows([], rides, now);
  assert.deepEqual(rows, riderRows([], rides, now));
  assert.equal(rows.find((r) => r.rideId === "missing").waitMs, null);
  assert.equal(rows.find((r) => r.rideId === "old").live, false);
  assert.equal(rows.find((r) => r.rideId === "old").stale, true);
  assert.equal(rows.find((r) => r.rideId === "done").waitMs, null);
  const [driver] = driverRows(
    [{ driverId: "driver", availability: "on_ride" }],
    rides,
    now,
  );
  assert.equal(driver.tripMs, 60000);
  assert.equal(driver.tripMs, rows.find((r) => r.rideId === "trip").tripMs);
  assert.deepEqual(rides, before);
});

test("Prometheus failure issues only three queries and remains visible", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    throw new Error("offline");
  });
  assert.match((await heatmap([])).error, /Prometheus unreachable/);
  assert.equal(calls, 3);
  globalThis.fetch = async () => new Response('{"status":"success","data":{}}');
  assert.match((await heatmap([])).error, /Prometheus query failed/);
});

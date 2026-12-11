import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createAdminServer, createPublicServer, memoryStore } from "../src/main.js";

test("profile snapshots isolate nested preferences on seed, write and read", async () => {
  const profile = { passengerId: "p", preferences: { alerts: ["rides"] } };
  const store = memoryStore([profile]);
  profile.preferences.alerts.length = 0;
  (await store.list())[0].preferences.alerts.push("news");
  assert.deepEqual((await store.get("p")).preferences.alerts, ["rides"]);
  const fields = { displayName: "Pat", phoneNumber: "100", preferences: { alerts: ["offers"] } };
  const saved = await store.upsert("p", fields);
  fields.preferences.alerts.length = 0;
  saved.preferences.alerts.push("other");
  assert.deepEqual((await store.get("p")).preferences.alerts, ["offers"]);
});

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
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
  const server = createAdminServer("passenger-service");
  const port = await listen(server);
  try {
    const res = await get(port, "/healthz");
    assert.equal(res.status, 200);
  } finally {
    server.close();
  }
});

test("GET /readyz returns 200", async () => {
  const server = createAdminServer("passenger-service");
  const port = await listen(server);
  try {
    const res = await get(port, "/readyz");
    assert.equal(res.status, 200);
  } finally {
    server.close();
  }
});

test("GET /metrics exposes refmsbench_up", async () => {
  const server = createAdminServer("passenger-service");
  const port = await listen(server);
  try {
    const res = await get(port, "/metrics");
    assert.equal(res.status, 200);
    assert.match(res.body, /refmsbench_up/);
  } finally {
    server.close();
  }
});

test("GET /unknown returns 404", async () => {
  const server = createAdminServer("passenger-service");
  const port = await listen(server);
  try {
    const res = await get(port, "/unknown");
    assert.equal(res.status, 404);
  } finally {
    server.close();
  }
});

test("ride-context 200 for active passenger", async () => {
  const server = createPublicServer(
    memoryStore([{ passengerId: "psg_1001", status: "active", defaultPaymentMethodId: "pm_1001" }])
  );
  const port = await listen(server);
  try {
    const res = await get(port, "/passengers/psg_1001/ride-context");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.passengerId, "psg_1001");
    assert.equal(body.allowedToRequestRide, true);
    assert.equal(body.defaultPaymentMethodId, "pm_1001");
  } finally {
    server.close();
  }
});

test("ride-context 404 for unknown passenger", async () => {
  const server = createPublicServer(memoryStore([]));
  const port = await listen(server);
  try {
    const res = await get(port, "/passengers/psg_missing/ride-context");
    assert.equal(res.status, 404);
  } finally {
    server.close();
  }
});

function request(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : "";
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

test("GET profile 404 for unknown passenger", async () => {
  const server = createPublicServer(memoryStore([]));
  const port = await listen(server);
  try {
    const res = await get(port, "/passengers/psg_missing");
    assert.equal(res.status, 404);
  } finally {
    server.close();
  }
});

test("PUT then GET passenger profile", async () => {
  const server = createPublicServer(memoryStore([]));
  const port = await listen(server);
  try {
    const missing = await request(port, "PUT", "/passengers/psg_1001", { displayName: "Ada" });
    assert.equal(missing.status, 400);
    const put = await request(port, "PUT", "/passengers/psg_1001", {
      displayName: "Ada Rider",
      phoneNumber: "+15550101010",
    });
    assert.equal(put.status, 200);
    const body = JSON.parse(put.body);
    assert.equal(body.passengerId, "psg_1001");
    assert.equal(body.displayName, "Ada Rider");
    assert.equal(body.status, "active");
    const got = await get(port, "/passengers/psg_1001");
    assert.equal(got.status, 200);
    assert.equal(JSON.parse(got.body).phoneNumber, "+15550101010");
    const listed = await get(port, "/passengers");
    assert.equal(listed.status, 200);
    const roster = JSON.parse(listed.body);
    assert.equal(roster.passengers.length, 1);
    assert.equal(roster.passengers[0].passengerId, "psg_1001");
    assert.equal(roster.passengers[0].phoneNumber, undefined);
  } finally {
    server.close();
  }
});

test("PUT without preferences keeps the stored preferences", async () => {
  const store = memoryStore([]);
  await store.upsert("psg_pref", {
    displayName: "Ada Rider",
    phoneNumber: "+15550101010",
    preferences: { language: "uk" },
  });
  const kept = await store.upsert("psg_pref", {
    displayName: "Ada Rider",
    phoneNumber: "+15550101011",
  });
  assert.deepEqual(kept.preferences, { language: "uk" });
  const cleared = await store.upsert("psg_pref", {
    displayName: "Ada Rider",
    phoneNumber: "+15550101011",
    preferences: { language: "en" },
  });
  assert.deepEqual(cleared.preferences, { language: "en" });
});

test("PUT rejects invalid JSON shapes and field types without touching the store", async () => {
  let writes = 0;
  const server = createPublicServer({upsert() { writes++; throw new Error("unexpected write"); }});
  const port = await listen(server);
  try {
    for (const body of [null, [], true, 42, {displayName: {}, phoneNumber: "123"},
      {displayName: "Ada", phoneNumber: 123}, {displayName: " ", phoneNumber: "123"},
      {displayName: "Ada", phoneNumber: "123", preferences: []}]) {
      assert.equal((await request(port, "PUT", "/passengers/psg_bad", body)).status, 400);
    }
    assert.equal(writes, 0);
  } finally { server.close(); }
});

test("invalid encoding and oversized profiles are client errors without a store write", async () => {
  const store = memoryStore();
  const server = createPublicServer(store);
  const port = await listen(server);
  try {
    assert.equal((await get(port, "/passengers/%ZZ")).status, 400);
    const oversized = await request(port, "PUT", "/passengers/p", { displayName: "x".repeat(1 << 20), phoneNumber: "123" });
    assert.equal(oversized.status, 413);
    assert.equal(await store.get("p"), null);
    assert.equal((await request(port, "PUT", "/passengers/p", { displayName: "Ada", phoneNumber: "123" })).status, 200);
  } finally { server.close(); }
});

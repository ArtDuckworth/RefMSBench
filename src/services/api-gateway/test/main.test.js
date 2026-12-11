import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import { renderCommon } from "../src/catalog.js";
import { createAdminServer } from "../src/admin.js";
import { createPublicServer } from "../src/public.js";
import { loadJwks } from "../src/jwt.js";
import { agentFor, forward } from "../src/proxy.js";

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function request(port, method, path, { body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : "";
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: {
          ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
          ...headers,
        },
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

function get(port, path) {
  return request(port, "GET", path);
}

test("keep-alive is disabled only for fare-service DNS", () => {
  assert.equal(agentFor(new URL("http://fare-service:8085/fare-estimates")), false);
  assert.notEqual(agentFor(new URL("http://127.0.0.1:8085/fare-estimates")), false);
  assert.notEqual(agentFor(new URL("http://ride-service:8086/rides")), false);
});

test("NO_KEEPALIVE_HOSTS overrides which upstreams skip keep-alive", () => {
  const previous = process.env.NO_KEEPALIVE_HOSTS;
  try {
    process.env.NO_KEEPALIVE_HOSTS = "ride-service, driver-service";
    assert.equal(agentFor(new URL("http://ride-service:8086/rides")), false);
    assert.equal(agentFor(new URL("http://driver-service:8083/drivers")), false);
    assert.notEqual(agentFor(new URL("http://fare-service:8085/fare-estimates")), false);
  } finally {
    if (previous === undefined) delete process.env.NO_KEEPALIVE_HOSTS;
    else process.env.NO_KEEPALIVE_HOSTS = previous;
  }
});

test("forward times out a hung upstream", async () => {
  process.env.UPSTREAM_TIMEOUT_MS = "50";
  const hung = http.createServer(() => {});
  const port = await listen(hung);
  try {
    await assert.rejects(
      () => forward(new URL(`http://127.0.0.1:${port}/`), { method: "GET", body: "", headers: {} }),
      (err) => err.code === "UPSTREAM_TIMEOUT" || err.code === "ECONNRESET"
    );
  } finally {
    hung.close();
    delete process.env.UPSTREAM_TIMEOUT_MS;
  }
});

test("GET /healthz returns 200", async () => {
  const server = createAdminServer("api-gateway");
  const port = await listen(server);
  try {
    const res = await get(port, "/healthz");
    assert.equal(res.status, 200);
  } finally {
    server.close();
  }
});

test("GET /readyz returns 200", async () => {
  const server = createAdminServer("api-gateway");
  const port = await listen(server);
  try {
    const res = await get(port, "/readyz");
    assert.equal(res.status, 200);
  } finally {
    server.close();
  }
});

test("GET /metrics exposes refmsbench_up", async () => {
  const server = createAdminServer("api-gateway");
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
  const server = createAdminServer("api-gateway");
  const port = await listen(server);
  try {
    const res = await get(port, "/unknown");
    assert.equal(res.status, 404);
  } finally {
    server.close();
  }
});

test("register and login proxy to identity", async () => {
  const identity = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (req.url === "/identities/login" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ accessToken: "tok", tokenType: "Bearer", expiresInSeconds: 3600, user: { userId: "psg_1", email: "a@b.c", role: "passenger", status: "active" } }));
        return;
      }
      if (req.url === "/identities/register" && req.method === "POST") {
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ userId: "psg_1", email: "a@b.c", role: "passenger", status: "active" }));
        return;
      }
      res.writeHead(404).end();
    });
  });
  const idPort = await listen(identity);
  process.env.IDENTITY_SERVICE_URL = `http://127.0.0.1:${idPort}`;
  process.env.JWT_JWKS = JSON.stringify({ keys: [] });
  process.env.JWT_ISSUER = "refmsbench";
  process.env.JWT_AUDIENCE = "refmsbench";
  await loadJwks();
  const gw = createPublicServer("api-gateway");
  const port = await listen(gw);
  try {
    const reg = await request(port, "POST", "/auth/register", {
      body: { email: "a@b.c", password: "correct-horse-battery", role: "passenger" },
    });
    assert.equal(reg.status, 201);
    const login = await request(port, "POST", "/auth/login", {
      body: { email: "a@b.c", password: "correct-horse-battery" },
    });
    assert.equal(login.status, 200);
    assert.match(login.body, /accessToken/);
  } finally {
    gw.close();
    identity.close();
  }
});

test("gateway HTTP metrics use route templates for ride and offer IDs", async () => {
  process.env.JWT_JWKS = JSON.stringify({ keys: [] });
  await loadJwks();
  const gw = createPublicServer("api-gateway");
  const port = await listen(gw);
  try {
    for (const id of ["metric_sample_a", "metric_sample_b"]) {
      const ride = await request(port, "GET", `/rides/${id}`);
      const offer = await request(port, "POST", `/drivers/me/offers/${id}/response`);
      assert.equal(ride.status, 401);
      assert.equal(offer.status, 401);
    }
    const metrics = renderCommon("api-gateway");
    assert.doesNotMatch(metrics, /metric_sample_/);
    for (const route of ["/rides/{id}", "/drivers/me/offers/{id}/response"]) {
      const rows = metrics.split("\n").filter((s) =>
        s.startsWith("refmsbench_http_server_requests_total{") &&
        s.includes(`route="${route}"`) && s.includes('status_code="401"'));
      assert.equal(rows.length, 1);
      assert.ok(Number(rows[0].split(" ").at(-1)) >= 2);
    }
  } finally {
    gw.close();
  }
});

test("protected route without token is 401", async () => {
  process.env.JWT_JWKS = JSON.stringify({ keys: [] });
  process.env.FARE_SERVICE_URL = "http://127.0.0.1:9";
  process.env.RIDE_SERVICE_URL = "http://127.0.0.1:9";
  await loadJwks();
  const gw = createPublicServer("api-gateway");
  const port = await listen(gw);
  try {
    const fare = await request(port, "POST", "/fares/estimate", {
      body: { pickup: { latitude: 1, longitude: 2 }, destination: { latitude: 3, longitude: 4 } },
    });
    assert.equal(fare.status, 401);
    const start = await request(port, "PATCH", "/rides/ride_1/start", {
      body: { startedAt: "2026-01-06T00:10:00Z" },
    });
    assert.equal(start.status, 401);
    const me = await request(port, "GET", "/passengers/me");
    assert.equal(me.status, 401);
    const driverMe = await request(port, "GET", "/drivers/me");
    assert.equal(driverMe.status, 401);
    const health = await request(port, "GET", "/admin/health");
    assert.equal(health.status, 401);
  } finally {
    gw.close();
  }
});

test("valid passenger JWT is forwarded to fare-service", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  jwk.kid = "k1";
  jwk.use = "sig";
  jwk.alg = "RS256";
  process.env.JWT_JWKS = JSON.stringify({ keys: [jwk] });
  process.env.JWT_ISSUER = "refmsbench";
  process.env.JWT_AUDIENCE = "refmsbench";
  await loadJwks();

  let captured = "";
  const fare = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      captured = Buffer.concat(chunks).toString();
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          fareEstimateId: "fare_1",
          passengerId: "psg_1",
          amountCents: 100,
          currency: "USD",
          estimatedEtaSeconds: 60,
          expiresAt: "2026-01-01T00:05:00Z",
        })
      );
    });
  });
  const farePort = await listen(fare);
  process.env.FARE_SERVICE_URL = `http://127.0.0.1:${farePort}`;

  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "k1" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ sub: "psg_1", role: "passenger", iss: "refmsbench", aud: "refmsbench", iat: now, exp: now + 3600 })
  ).toString("base64url");
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString("base64url");
  const token = `${header}.${payload}.${sig}`;

  const gw = createPublicServer("api-gateway");
  const port = await listen(gw);
  try {
    const res = await request(port, "POST", "/fares/estimate", {
      body: { pickup: { latitude: 40.7, longitude: -74 }, destination: { latitude: 40.8, longitude: -73.9 } },
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 201);
    const json = JSON.parse(res.body);
    assert.equal(json.fareEstimateId, "fare_1");
    assert.equal(json.passengerId, undefined);
    assert.match(captured, /psg_1/);
  } finally {
    gw.close();
    fare.close();
  }
});

test("savePaymentMethod injects jwt.sub as passengerId", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  jwk.kid = "k1";
  jwk.use = "sig";
  jwk.alg = "RS256";
  process.env.JWT_JWKS = JSON.stringify({ keys: [jwk] });
  process.env.JWT_ISSUER = "refmsbench";
  process.env.JWT_AUDIENCE = "refmsbench";
  await loadJwks();

  let captured = "";
  const pay = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      captured = Buffer.concat(chunks).toString();
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ paymentMethodId: "pm_1", passengerId: "psg_1", displayName: "Visa", status: "active" }));
    });
  });
  const payPort = await listen(pay);
  process.env.PAYMENT_SERVICE_URL = `http://127.0.0.1:${payPort}`;
  const gw = createPublicServer("api-gateway");
  const port = await listen(gw);
  try {
    const res = await request(port, "POST", "/payment-methods", {
      body: { providerReference: "tok_visa", displayName: "Visa", passengerId: "psg_other" },
      headers: { Authorization: `Bearer ${mintToken(privateKey, { sub: "psg_1", role: "passenger" })}` },
    });
    assert.equal(res.status, 201);
    assert.match(captured, /"passengerId":"psg_1"/);
    assert.doesNotMatch(captured, /psg_other/);
  } finally {
    gw.close();
    pay.close();
  }
});

function mintToken(privateKey, { sub, role }) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "k1" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ sub, role, iss: "refmsbench", aud: "refmsbench", iat: now, exp: now + 3600 })
  ).toString("base64url");
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

test("passenger and driver me routes forward to owning services", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  jwk.kid = "k1";
  jwk.use = "sig";
  jwk.alg = "RS256";
  process.env.JWT_JWKS = JSON.stringify({ keys: [jwk] });
  process.env.JWT_ISSUER = "refmsbench";
  process.env.JWT_AUDIENCE = "refmsbench";
  await loadJwks();

  let passengerPath = "";
  const passenger = http.createServer((req, res) => {
    passengerPath = req.url;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ passengerId: "psg_1", displayName: "Ada", phoneNumber: "+1", status: "active",
      preferences: { defaultPickupNote: "front door" }, defaultPaymentMethodId: "pm_owned", internalField: "withheld" }));
  });
  const passengerPort = await listen(passenger);
  process.env.PASSENGER_SERVICE_URL = `http://127.0.0.1:${passengerPort}`;

  let driverPath = "";
  const driver = http.createServer((req, res) => {
    driverPath = `${req.method} ${req.url}`;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ driverId: "drv_1", displayName: "Grace", status: "active", availability: "available", vehicle: {} }));
  });
  const driverPort = await listen(driver);
  process.env.DRIVER_SERVICE_URL = `http://127.0.0.1:${driverPort}`;

  const gw = createPublicServer("api-gateway");
  const port = await listen(gw);
  try {
    const pToken = mintToken(privateKey, { sub: "psg_1", role: "passenger" });
    const dToken = mintToken(privateKey, { sub: "drv_1", role: "driver" });
    const profile = await request(port, "GET", "/passengers/me", { headers: { Authorization: `Bearer ${pToken}` } });
    assert.equal(profile.status, 200);
    assert.equal(passengerPath, "/passengers/psg_1");
    const expectedProfile = { passengerId: "psg_1", displayName: "Ada", phoneNumber: "+1", status: "active",
      preferences: { defaultPickupNote: "front door" }, defaultPaymentMethodId: "pm_owned" };
    assert.deepEqual(JSON.parse(profile.body), expectedProfile);
    const updated = await request(port, "PUT", "/passengers/me", {
      headers: { Authorization: `Bearer ${pToken}` },
      body: { displayName: "Ada", phoneNumber: "+1", defaultPaymentMethodId: "pm_owned" },
    });
    assert.equal(updated.status, 200);
    assert.deepEqual(JSON.parse(updated.body), expectedProfile);
    const avail = await request(port, "PATCH", "/drivers/me/availability", {
      body: { availability: "available" },
      headers: { Authorization: `Bearer ${dToken}` },
    });
    assert.equal(avail.status, 200);
    assert.equal(driverPath, "PATCH /drivers/drv_1/availability");
  } finally {
    gw.close();
    passenger.close();
    driver.close();
  }
});

test("CORS preflight allows UI origins", async () => {
  process.env.JWT_JWKS = JSON.stringify({ keys: [] });
  await loadJwks();
  const gw = createPublicServer("api-gateway");
  const port = await listen(gw);
  try {
    const res = await request(port, "OPTIONS", "/fares/estimate", {
      headers: {
        Origin: "http://localhost:3101",
        "Access-Control-Request-Method": "POST",
      },
    });
    assert.equal(res.status, 204);
    const allowed = await new Promise((resolve, reject) => {
      http
        .request(
          {
            host: "127.0.0.1",
            port,
            path: "/auth/login",
            method: "OPTIONS",
            headers: { Origin: "http://localhost:3101" },
          },
          (r) => {
            resolve(r.headers["access-control-allow-origin"]);
          }
        )
        .on("error", reject)
        .end();
    });
    assert.equal(allowed, "http://localhost:3101");
  } finally {
    gw.close();
  }
});

test("GET /rides/{id} accepts passenger and driver JWTs and admin health has no downstream hop", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  jwk.kid = "k1";
  jwk.use = "sig";
  jwk.alg = "RS256";
  process.env.JWT_JWKS = JSON.stringify({ keys: [jwk] });
  process.env.JWT_ISSUER = "refmsbench";
  process.env.JWT_AUDIENCE = "refmsbench";
  await loadJwks();

  let ridePath = "";
  let rideActor = "";
  const ride = http.createServer((req, res) => {
    ridePath = req.url;
    rideActor = `${req.headers["x-refmsbench-actor-id"]}:${req.headers["x-refmsbench-actor-role"]}`;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ rideId: "ride_1", status: "accepted" }));
  });
  const ridePort = await listen(ride);
  process.env.RIDE_SERVICE_URL = `http://127.0.0.1:${ridePort}`;

  const probe = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
  });
  const probePort = await listen(probe);
  process.env.ADMIN_HEALTH_TARGETS = `identity-service=http://127.0.0.1:${probePort}/healthz`;

  let notifyPath = "";
  const notify = http.createServer((req, res) => {
    notifyPath = req.url;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ offers: [] }));
  });
  const notifyPort = await listen(notify);
  process.env.NOTIFICATION_SERVICE_URL = `http://127.0.0.1:${notifyPort}`;

  const gw = createPublicServer("api-gateway");
  const port = await listen(gw);
  try {
    const pToken = mintToken(privateKey, { sub: "psg_1", role: "passenger" });
    const dToken = mintToken(privateKey, { sub: "drv_1", role: "driver" });
    const aToken = mintToken(privateKey, { sub: "adm_1", role: "admin" });
    const asPassenger = await request(port, "GET", "/rides/ride_1", { headers: { Authorization: `Bearer ${pToken}` } });
    assert.equal(asPassenger.status, 200);
    const asDriver = await request(port, "GET", "/rides/ride_1", { headers: { Authorization: `Bearer ${dToken}` } });
    assert.equal(asDriver.status, 200);
    const asAdmin = await request(port, "GET", "/rides/ride_1", { headers: { Authorization: `Bearer ${aToken}` } });
    assert.equal(asAdmin.status, 200);
    const active = await request(port, "GET", "/drivers/me/ride", { headers: { Authorization: `Bearer ${dToken}` } });
    assert.equal(active.status, 200);
    assert.equal(ridePath, "/rides?driverId=drv_1");
    assert.equal(rideActor, "drv_1:driver");
    const offers = await request(port, "GET", "/drivers/me/offers", { headers: { Authorization: `Bearer ${dToken}` } });
    assert.equal(offers.status, 200);
    assert.equal(notifyPath, "/offers?driverId=drv_1");
    const health = await request(port, "GET", "/admin/health", { headers: { Authorization: `Bearer ${aToken}` } });
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.body).checks["identity-service"], "ok");
    const forbidden = await request(port, "GET", "/admin/health", { headers: { Authorization: `Bearer ${pToken}` } });
    assert.equal(forbidden.status, 403);
    let offerPath = "";
    let actor = "";
    notifyPath = "";
    const capture = http.createServer((req, res) => {
      offerPath = req.url;
      actor = `${req.headers["x-refmsbench-actor-id"]}:${req.headers["x-refmsbench-actor-role"]}`;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ commandId: "cmd_1", result: "accepted" }));
    });
    const capturePort = await listen(capture);
    process.env.NOTIFICATION_SERVICE_URL = `http://127.0.0.1:${capturePort}`;
    const respond = await request(port, "POST", "/drivers/me/offers/cmd_1/response", {
      body: { decision: "accept" },
      headers: { Authorization: `Bearer ${dToken}` },
    });
    assert.equal(respond.status, 200);
    assert.equal(offerPath, "/offers/cmd_1/response?driverId=drv_1");
    assert.equal(actor, "drv_1:driver");
    capture.close();
  } finally {
    gw.close();
    ride.close();
    probe.close();
    notify.close();
  }
});

test("forward rejects truncated and oversized upstream responses", async () => {
  const upstream = http.createServer((req, res) => {
    if (req.url === "/large") return res.end("x".repeat((1 << 20) + 1));
    res.writeHead(200, { "Content-Length": 100 });
    res.write("partial");
    setImmediate(() => res.destroy());
  });
  const port = await listen(upstream);
  try {
    for (const path of ["/partial", "/large"]) {
      await assert.rejects(forward(new URL(`http://127.0.0.1:${port}${path}`), { method: "GET", body: "", headers: {} }));
    }
  } finally { upstream.close(); }
});

test("gateway rejects non-object and oversized JSON without forwarding", async () => {
  const gateway = createPublicServer("api-gateway");
  const port = await listen(gateway);
  try {
    assert.equal((await request(port, "POST", "/auth/login", { body: [] })).status, 400);
    assert.equal((await request(port, "POST", "/auth/login", { body: "text" })).status, 400);
    assert.equal((await request(port, "POST", "/auth/login", { body: { email: "x".repeat(1 << 20) } })).status, 413);
  } finally { gateway.close(); }
});

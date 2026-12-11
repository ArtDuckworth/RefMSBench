import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createAdminServer, createPublicServer, confirmAuthorization } from "../src/main.js";
import { publish } from "../src/broker.js";
import { resetProviderFixture } from "../src/provider.js";
import { consumeConfirm } from "../src/confirm/consume.js";

function withServer(fn) {
  return new Promise((resolve, reject) => {
    const server = createAdminServer("payment-service");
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

test("publish waits for broker confirms", async () => {
  let confirmed = 0;
  const ch = {
    publish() {
      return true;
    },
    async waitForConfirms() {
      confirmed += 1;
    },
  };
  await publish(ch, "refmsbench.topic", "payment.events", { eventId: "evt_1" }, {});
  assert.equal(confirmed, 1);
});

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

test("metrics count payment authorizations by kind", async () => {
  const { authorization, render } = await import("../src/metrics.js");
  authorization("estimate", "authorized");
  authorization("final", "validation");
  const body = render("payment-service");
  assert.match(body, /refmsbench_payment_authorizations_total\{service="payment-service",kind="estimate",result="authorized"\} [1-9]/);
  assert.match(body, /refmsbench_payment_authorizations_total\{service="payment-service",kind="final",result="validation"\} [1-9]/);
});

test("GET /unknown returns 404", async () => {
  await withServer(async (port) => {
    const res = await get(port, "/unknown");
    assert.equal(res.status, 404);
  });
});

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function request(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? "" : typeof body === "string" ? body : JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method,
        headers: payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {},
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

function fareStub() {
  return {
    ResolveFareEstimate(req, md, options, cb) {
      if (typeof md === "function") cb = md;
      cb(null, { fareEstimateId: req.fareEstimateId, amountCents: 2450, currency: "USD", valid: true });
    },
  };
}

function memoryAuthPool() {
  const auths = [];
  const methods = [];
  const outbox = [];
  return {
    outbox,
    async query(sql, params) {
      const s = sql.replace(/\s+/g, " ");
      if (s.includes("FROM payment.methods WHERE payment_method_id=")) {
        const rows = methods.filter((m) => m.payment_method_id === params[0]).map((m) => ({ passenger_id: m.passenger_id }));
        return { rowCount: rows.length, rows };
      }
      if (s.includes("FROM payment.authorizations WHERE ride_id=")) {
        const rows = auths.filter((a) => a.ride_id === params[0]);
        return { rowCount: rows.length, rows };
      }
      if (s.includes("FROM payment.authorizations WHERE authorization_id=")) {
        const rows = auths.filter((a) => a.authorization_id === params[0]);
        return { rowCount: rows.length, rows };
      }
      if (s.includes("INSERT INTO payment.methods")) {
        const row = {
          payment_method_id: params[0],
          passenger_id: params[1],
          provider_reference: params[2],
          display_name: params[3],
          status: "active",
        };
        const existing = methods.find((m) => m.payment_method_id === params[0]);
        if (existing) {
          Object.assign(existing, row);
          return { rowCount: 1, rows: [existing] };
        }
        methods.push(row);
        return { rowCount: 1, rows: [row] };
      }
      if (s.includes("INSERT INTO payment.authorizations")) {
        if (auths.some((a) => a.authorization_id === params[0])) {
          return { rowCount: 0, rows: [] };
        }
        const hasRide = s.includes("ride_id");
        if (hasRide && auths.some((a) => a.ride_id === params[2])) {
          const err = new Error("duplicate ride_id");
          err.code = "23505";
          throw err;
        }
        if (s.includes("INSERT INTO payment.outbox")) outbox.push(JSON.parse(params[params.length - 1]));
        auths.push({
          authorization_id: params[0],
          passenger_id: params[1],
          ride_id: hasRide ? params[2] : null,
          fare_estimate_id: hasRide ? null : params[2],
          payment_method_id: params[3],
          amount_cents: params[4],
          currency: params[5],
          status: params[6],
          confirmation: "",
        });
        return { rowCount: 1, rows: [{ authorization_id: params[0] }] };
      }
      if (s.includes("UPDATE payment.authorizations SET confirmation=")) {
        const next = params[1] || (s.includes("confirmation='failed'") ? "failed" : "confirmed");
        const row = auths.find((a) => a.authorization_id === params[0] && a.confirmation === "");
        if (row) row.confirmation = next;
        return { rowCount: row ? 1 : 0, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    },
  };
}

test("POST /payments/authorize IDs are derived from the fare estimate", async () => {
  const server = createPublicServer({ pool: null, grpc: fareStub(), channel: null, exchange: "refmsbench.topic" });
  const port = await listen(server);
  try {
    const body = { passengerId: "psg_1", paymentMethodId: "pm_1001", fareEstimateId: "fare_same" };
    const first = await request(port, "POST", "/payments/authorize", body);
    const second = await request(port, "POST", "/payments/authorize", body);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(JSON.parse(first.body).authorizationId, JSON.parse(second.body).authorizationId);
    assert.match(JSON.parse(first.body).authorizationId, /^auth_/);
  } finally {
    server.close();
  }
});

test("POST /payments/authorize-final is unique by rideId", async () => {
  const pool = memoryAuthPool();
  await pool.query(
    "INSERT INTO payment.methods (payment_method_id, passenger_id, provider_reference, display_name, status) VALUES ($1,$2,$3,$4,$5)",
    ["pm_1001", "psg_1"]
  );
  const server = createPublicServer({ pool, grpc: fareStub(), channel: null, exchange: "refmsbench.topic" });
  const port = await listen(server);
  try {
    const body = {
      rideId: "ride_final_1",
      passengerId: "psg_1",
      paymentMethodId: "pm_1001",
      amountCents: 2680,
      currency: "USD",
    };
    const first = await request(port, "POST", "/payments/authorize-final", body);
    assert.equal(first.status, 200);
    const a = JSON.parse(first.body);
    assert.equal(a.status, "authorized");
    assert.match(a.authorizationId, /^auth_/);
    const second = await request(port, "POST", "/payments/authorize-final", { ...body, amountCents: 9999 });
    assert.equal(second.status, 200);
    const b = JSON.parse(second.body);
    assert.equal(b.authorizationId, a.authorizationId);
    assert.equal(b.amountCents, 2680);
  } finally {
    server.close();
  }
});

test("POST /payments/authorize-final validates the body", async () => {
  const server = createPublicServer({ pool: null, grpc: fareStub(), channel: null, exchange: "refmsbench.topic" });
  const port = await listen(server);
  try {
    for (const amountCents of [null, "", "123", -1, 1.5, 2147483648]) {
      const invalid = await request(port, "POST", "/payments/authorize-final", { rideId: "r", passengerId: "p", paymentMethodId: "pm", currency: "USD", amountCents });
      assert.equal(invalid.status, 400);
    }
    for (const malformed of ["null", "[]", "42"]) {
      assert.equal((await request(port, "POST", "/payments/authorize-final", malformed)).status, 400);
    }
    const res = await request(port, "POST", "/payments/authorize-final", { rideId: "ride_1" });
    assert.equal(res.status, 400);
    const badJson = await request(port, "POST", "/payments/authorize", "{not json");
    assert.equal(badJson.status, 400);
  } finally {
    server.close();
  }
});

test("confirmAuthorization preserves its outcome and replays messages on retry", async () => {
  const pool = memoryAuthPool();
  await pool.query(
    "INSERT INTO payment.authorizations (authorization_id, passenger_id, ride_id, payment_method_id, amount_cents, currency, status) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    ["auth_1", "psg_1", "ride_1", "pm_1001", 2680, "USD", "authorized"]
  );
  await pool.query(
    "INSERT INTO payment.authorizations (authorization_id, passenger_id, ride_id, payment_method_id, amount_cents, currency, status) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    ["auth_2", "psg_1", "ride_2", "pm_1001", 2680, "USD", "authorized"]
  );
  const payload = { authorizationId: "auth_1", rideId: "ride_1", passengerId: "psg_1", amountCents: 2680, currency: "USD" };
  assert.deepEqual(await confirmAuthorization(pool, payload), { status: "confirmed", publish: true });
  assert.deepEqual(await confirmAuthorization(pool, payload), { status: "confirmed", publish: true });
  assert.deepEqual(
    await confirmAuthorization(pool, { authorizationId: "auth_2", rideId: "ride_2", passengerId: "psg_1", amountCents: 1, currency: "USD" }),
    { status: "failed", publish: true }
  );
  assert.deepEqual(await confirmAuthorization(null, { authorizationId: "auth_x", rideId: "ride_x" }), { status: "failed", publish: true });
  assert.deepEqual(await confirmAuthorization(pool, {}), { status: "failed", publish: true });
});

test("POST /payments/authorize rejects another passenger's method except shared fixture pm_1001", async () => {
  const pool = memoryAuthPool();
  await pool.query(
    "INSERT INTO payment.methods (payment_method_id, passenger_id, provider_reference, display_name, status) VALUES ($1,$2,$3,$4,$5)",
    ["pm_private", "psg_1"]
  );
  await pool.query(
    "INSERT INTO payment.methods (payment_method_id, passenger_id, provider_reference, display_name, status) VALUES ($1,$2,$3,$4,$5)",
    ["pm_1001", "psg_1001"]
  );
  const server = createPublicServer({ pool, grpc: fareStub(), channel: null, exchange: "refmsbench.topic" });
  const port = await listen(server);
  try {
    const stolen = await request(port, "POST", "/payments/authorize", {
      passengerId: "psg_2",
      paymentMethodId: "pm_private",
      fareEstimateId: "fare_stolen",
    });
    assert.equal(stolen.status, 403);
    const shared = await request(port, "POST", "/payments/authorize", {
      passengerId: "psg_2",
      paymentMethodId: "pm_1001",
      fareEstimateId: "fare_shared",
    });
    assert.equal(shared.status, 200);
    const missing = await request(port, "POST", "/payments/authorize", {
      passengerId: "psg_2",
      paymentMethodId: "pm_missing",
      fareEstimateId: "fare_missing",
    });
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});

test("POST /payment-methods upserts an owned method", async () => {
  const pool = memoryAuthPool();
  const server = createPublicServer({ pool, grpc: fareStub(), channel: null, exchange: "refmsbench.topic" });
  const port = await listen(server);
  try {
    const first = await request(port, "POST", "/payment-methods", {
      passengerId: "psg_1",
      providerReference: "tok_visa_1",
      displayName: "Visa ending 1111",
    });
    assert.equal(first.status, 201);
    const saved = JSON.parse(first.body);
    assert.match(saved.paymentMethodId, /^pm_/);
    assert.equal(saved.passengerId, "psg_1");
    const second = await request(port, "POST", "/payment-methods", {
      passengerId: "psg_1",
      providerReference: "tok_visa_1",
      displayName: "Visa ending 1111",
    });
    assert.equal(second.status, 201);
    assert.equal(JSON.parse(second.body).paymentMethodId, saved.paymentMethodId);
    const bad = await request(port, "POST", "/payment-methods", { passengerId: "psg_1" });
    assert.equal(bad.status, 400);
  } finally {
    server.close();
  }
});

test("authorize-final retry does not re-emit payment.authorized", async () => {
  const published = [];
  const channel = {
    publish(_ex, key) {
      published.push(key);
      return true;
    },
    async waitForConfirms() {},
  };
  const pool = memoryAuthPool();
  await pool.query(
    "INSERT INTO payment.methods (payment_method_id, passenger_id, provider_reference, display_name, status) VALUES ($1,$2,$3,$4,$5)",
    ["pm_1001", "psg_1"]
  );
  const server = createPublicServer({ pool, grpc: fareStub(), channel, exchange: "refmsbench.topic" });
  const port = await listen(server);
  const body = {
    rideId: "ride_emit_1",
    passengerId: "psg_1",
    paymentMethodId: "pm_1001",
    amountCents: 2680,
    currency: "USD",
  };
  try {
    assert.equal((await request(port, "POST", "/payments/authorize-final", body)).status, 200);
    assert.equal((await request(port, "POST", "/payments/authorize-final", body)).status, 200);
    assert.equal(published.length, 0);
    assert.equal(pool.outbox.length, 1);
    assert.equal(pool.outbox[0].payload.eventType, "payment.authorized");
  } finally {
    server.close();
  }
});

test("provider fixture can reject authorize-final and fail confirm", async () => {
  process.env.PAYMENT_PROVIDER_JSON = JSON.stringify({
    defaultAuthorize: "rejected",
    defaultConfirm: "confirmed",
    confirm: { auth_fix: "failed" },
  });
  resetProviderFixture();
  const pool = memoryAuthPool();
  await pool.query(
    "INSERT INTO payment.authorizations (authorization_id, passenger_id, ride_id, payment_method_id, amount_cents, currency, status) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    ["auth_fix", "psg_1", "ride_fix", "pm_1001", 2680, "USD", "authorized"]
  );
  const server = createPublicServer({ pool: null, grpc: fareStub(), channel: null, exchange: "refmsbench.topic" });
  const port = await listen(server);
  try {
    const declined = await request(port, "POST", "/payments/authorize-final", {
      rideId: "ride_declined",
      passengerId: "psg_1",
      paymentMethodId: "pm_1001",
      amountCents: 2680,
      currency: "USD",
    });
    assert.equal(declined.status, 402);
    const payload = { authorizationId: "auth_fix", rideId: "ride_fix", passengerId: "psg_1", amountCents: 2680, currency: "USD" };
    assert.deepEqual(await confirmAuthorization(pool, payload), { status: "failed", publish: true });
    assert.deepEqual(await confirmAuthorization(pool, payload), { status: "failed", publish: true });
  } finally {
    server.close();
    delete process.env.PAYMENT_PROVIDER_JSON;
    resetProviderFixture();
  }
});

test("confirmation redelivery recovers either failed publication with stable message IDs", async () => {
  // The database commit survives a failed broker confirm. Exercise the real
  // consumer so an ack without both result and event publication fails this test.
  for (const failedPublish of [1, 2]) {
    const pool = memoryAuthPool();
    await pool.query(
      "INSERT INTO payment.authorizations (authorization_id, passenger_id, ride_id, payment_method_id, amount_cents, currency, status) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      ["auth_retry", "psg_1", "ride_retry", "pm_1001", 2680, "USD", "authorized"]
    );
    const payload = { commandId: "cmd_retry", authorizationId: "auth_retry", rideId: "ride_retry", passengerId: "psg_1", amountCents: 2680, currency: "USD" };
    let handler, settle;
    let confirms = 0;
    const messages = [];
    const channel = {
      async assertQueue() {},
      async bindQueue() {},
      async prefetch() {},
      async consume(_queue, callback) { handler = callback; },
      publish(_exchange, key, body, options) {
        messages.push({ key, body: JSON.parse(body.toString()), id: options.headers.message_id });
        return true;
      },
      async waitForConfirms() {
        if (++confirms === failedPublish) throw new Error("injected broker confirm failure");
      },
      ack() { settle("ack"); },
      nack(_msg, _all, requeue) { settle(requeue ? "requeue" : "dead-letter"); },
    };
    await consumeConfirm({ pool, channel, exchange: "refmsbench.topic" });
    const deliver = (redelivered) => new Promise((resolve) => {
      settle = resolve;
      handler({ content: Buffer.from(JSON.stringify(payload)), fields: { redelivered }, properties: { headers: {} } });
    });
    assert.equal(await deliver(false), "requeue");
    const firstAttempt = messages.splice(0);
    assert.equal(await deliver(true), "ack");
    assert.deepEqual(messages.map((message) => message.key), ["payment.result", "payment.events"]);
    assert.equal(messages[0].body.status, "confirmed");
    assert.equal(messages[1].body.eventType, "payment.confirmed");
    for (const first of firstAttempt) {
      const replay = messages.find((message) => message.key === first.key);
      assert.equal(replay.id, first.id);
      assert.deepEqual(replay.body, first.body);
    }
  }
});


test("confirmation validates the entire command even after a successful replay", async () => {
  const pool = memoryAuthPool();
  await pool.query("INSERT INTO payment.authorizations (authorization_id, passenger_id, ride_id, payment_method_id, amount_cents, currency, status) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    ["auth_strict", "p", "r", "pm", 100, "USD", "authorized"]);
  const command = { authorizationId: "auth_strict", passengerId: "p", rideId: "r", amountCents: 100, currency: "USD" };
  for (const patch of [{ passengerId: undefined }, { currency: undefined }, { amountCents: "100" }, { rideId: "other" }]) {
    assert.equal((await confirmAuthorization(pool, { ...command, ...patch })).status, "failed");
  }
  assert.equal((await confirmAuthorization(pool, command)).status, "confirmed");
  assert.equal((await confirmAuthorization(pool, { ...command, rideId: "other" })).status, "failed");
  assert.equal((await confirmAuthorization(pool, command)).status, "confirmed");
});

test("payment method rejects non-string fields and oversized payloads", async () => {
  const server = createPublicServer({ pool: null, grpc: fareStub(), channel: null });
  const port = await listen(server);
  try {
    assert.equal((await request(port, "POST", "/payment-methods", { passengerId: {}, providerReference: "ref", displayName: "card" })).status, 400);
    assert.equal((await request(port, "POST", "/payment-methods", { passengerId: "p", providerReference: "ref", displayName: "x".repeat(1 << 20) })).status, 413);
  } finally { server.close(); }
});


test("payment method normalization preserves deterministic IDs and stored fields", async () => {
  const server = createPublicServer({ pool: memoryAuthPool(), grpc: fareStub(), channel: null });
  const port = await listen(server);
  try {
    const padded = await request(port, "POST", "/payment-methods", { passengerId: " p ", providerReference: " ref ", displayName: " card " });
    const normalized = await request(port, "POST", "/payment-methods", { passengerId: "p", providerReference: "ref", displayName: "card" });
    assert.equal(padded.status, 201);
    assert.equal(normalized.status, 201);
    assert.deepEqual(JSON.parse(padded.body), JSON.parse(normalized.body));
    assert.equal(JSON.parse(padded.body).passengerId, "p");
    assert.equal(JSON.parse(padded.body).displayName, "card");
  } finally { server.close(); }
});

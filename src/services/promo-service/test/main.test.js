import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createAdminServer, createPublicServer } from "../src/main.js";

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
  const server = createAdminServer("promo-service");
  const port = await listen(server);
  try {
    const res = await get(port, "/healthz");
    assert.equal(res.status, 200);
  } finally {
    server.close();
  }
});

test("GET /promos/{id} returns zero discount", async () => {
  const server = createPublicServer();
  const port = await listen(server);
  try {
    const res = await get(port, "/promos/psg_1001");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.passengerId, "psg_1001");
    assert.equal(body.discountBps, 0);
  } finally {
    server.close();
  }
});

test("malformed percent encoding is a client error and does not break later lookups", async () => {
  const server = createPublicServer();
  const port = await listen(server);
  try {
    assert.equal((await get(port, "/promos/%ZZ")).status, 400);
    const valid = await get(port, "/promos/unknown%20passenger");
    assert.equal(valid.status, 200);
    assert.deepEqual(JSON.parse(valid.body), { passengerId: "unknown passenger", discountBps: 0 });
    assert.equal((await get(port, "/unknown")).status, 404);
  } finally { server.close(); }
});

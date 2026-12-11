import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { MongoClient } from "mongodb";
import { recordOfferDecision } from "../src/consume/decision.js";

test("real MongoDB: decision rollback, restart and concurrent retries", { skip: !process.env.RECOVERY_MONGODB_URL }, async () => {
  let mongo = new MongoClient(process.env.RECOVERY_MONGODB_URL);
  await mongo.connect();
  const name = `recovery_${randomUUID().replaceAll("-", "")}`;
  let db = mongo.db(name);
  const offer = { commandId: "offer-recovery", driverId: "d", rideId: "r", expiresAt: new Date(Date.now() + 60000).toISOString(), traceId: "1".repeat(32), parentSpanId: "2".repeat(16), correlationId: "c", runId: "run" };
  try {
    await db.collection("driver_offer_attempts").createIndex({ commandId: 1 }, { unique: true });
    await db.collection("message_outbox").createIndex({ "headers.message_id": 1 }, { unique: true });
    await db.collection("driver_offer_attempts").insertOne(offer);
    const failOutbox = { collection(name) { return name === "message_outbox" ? { insertOne() { throw new Error("injected interruption"); } } : db.collection(name); } };
    await assert.rejects(recordOfferDecision(mongo, failOutbox, offer.commandId, "d", "accepted"), /injected/);
    await mongo.close(); mongo = new MongoClient(process.env.RECOVERY_MONGODB_URL); await mongo.connect(); db = mongo.db(name);
    assert.equal((await db.collection("driver_offer_attempts").findOne({ commandId: offer.commandId })).decision, undefined);
    const outcomes = await Promise.all(Array.from({ length: 4 }, () => recordOfferDecision(mongo, db, offer.commandId, "d", "accepted")));
    assert.ok(outcomes.every(x => x.result === "accepted"));
    assert.equal(await db.collection("message_outbox").countDocuments({}), 1);
    assert.equal((await recordOfferDecision(mongo, db, offer.commandId, "d", "declined")).reason, "conflict");
    assert.equal((await recordOfferDecision(mongo, db, offer.commandId, "other", "accepted")).reason, "forbidden");
  } finally { await db.dropDatabase(); await mongo.close(); }
});

test("real MongoDB: redelivered inbox events commit once and deduplicate after abort", { skip: !process.env.RECOVERY_MONGODB_URL, timeout: 20000 }, async () => {
  const { persistDelivery } = await import("../src/consume/persist.js");
  const mongo = new MongoClient(process.env.RECOVERY_MONGODB_URL);
  await mongo.connect();
  const db = mongo.db(`inbox_${randomUUID().replaceAll("-", "")}`);
  try {
    await db.collection("message_inbox").createIndex({ messageId: 1 }, { unique: true });
    const delivery = { key: "ride.lifecycle", payload: { eventId: "e1" }, messageId: "m1" };
    assert.deepEqual(await persistDelivery(mongo, db, delivery), { duplicate: false });
    assert.deepEqual(await persistDelivery(mongo, db, delivery), { duplicate: true });
    assert.equal(await db.collection("notification_history").countDocuments({}), 1);
  } finally { await db.dropDatabase(); await mongo.close(); }
});

test("real MongoDB: open-offer lookup excludes expired and decided offers in storage", { skip: !process.env.RECOVERY_MONGODB_URL }, async () => {
  const { listOpenOffers, setOfferCollection } = await import("../src/offers.js");
  const mongo = new MongoClient(process.env.RECOVERY_MONGODB_URL);
  await mongo.connect();
  const db = mongo.db(`offers_${randomUUID().replaceAll("-", "")}`);
  const col = db.collection("driver_offer_attempts");
  const realNow = Date.now;
  Date.now = () => Date.parse("2026-11-07T12:00:05.500Z");
  try {
    await col.insertMany([
      { commandId: "open", driverId: "d", expiresAt: new Date(Date.now() + 60000).toISOString() },
      { commandId: "no-expiry", driverId: "d" },
      { commandId: "expired", driverId: "d", expiresAt: new Date(Date.now() - 60000).toISOString() },
      { commandId: "decided", driverId: "d", decision: "accepted" },
      { commandId: "other", driverId: "other" },
      { commandId: "go-expired", driverId: "d", expiresAt: "2026-11-07T12:00:05Z" },
      { commandId: "offset-expired", driverId: "d", expiresAt: "2026-11-07T14:00:05+02:00" },
      { commandId: "offset-open", driverId: "d", expiresAt: "2026-11-07T10:01:00-02:00" },
    ]);
    setOfferCollection(col);
    assert.deepEqual((await listOpenOffers("d")).map(x => x.commandId).sort(), ["no-expiry", "offset-open", "open"]);
  } finally { Date.now = realNow; setOfferCollection(null); await db.dropDatabase(); await mongo.close(); }
});

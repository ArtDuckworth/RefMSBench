import amqplib from "amqplib";
import { MongoClient } from "mongodb";
import { withStore } from "./otel.js";
import { RECENT_NOTIFICATION_LIMIT, setHistoryQuery, setOfferCollection, setPublishOfferResult, setDecisionWriter } from "./offers.js";
import { recordOfferDecision } from "./consume/decision.js";
import { CONSUMER_PREFETCH, OUTBOX_POLL_MS, ROUTING_KEYS } from "./consume/constants.js";
import { handleDelivery } from "./consume/delivery.js";
import { enqueueOfferResult, publishOfferResult } from "./consume/offers.js";
import { publishUnpublished } from "./consume/outbox.js";

export async function consume() {
  const amqpUrl = process.env.AMQP_URL;
  if (!amqpUrl || !process.env.MONGODB_URL) throw new Error("notification requires AMQP_URL and MONGODB_URL");
  const exchange = process.env.AMQP_EXCHANGE || "refmsbench.topic";
  const ch = await openChannel(amqpUrl, exchange);
  const { mongo, db } = await openStore();
  setDecisionWriter((commandId, driverId, decision) => recordOfferDecision(mongo, db, commandId, driverId, decision));
  wireOfferPublisher(ch, exchange, db);
  if (db) drainOutbox(ch, exchange, db);
  await bindConsumers(ch, mongo, db, exchange);
  return { ready: () => storeAndBrokerReady(mongo, ch) };
}

async function openChannel(amqpUrl, exchange) {
  const conn = await amqplib.connect(amqpUrl);
  const ch = await conn.createConfirmChannel();
  await ch.assertExchange(exchange, "topic", { durable: true });
  return ch;
}

async function openStore() {
  if (!process.env.MONGODB_URL) return { mongo: null, db: null };
  const mongo = new MongoClient(process.env.MONGODB_URL);
  await mongo.connect();
  const db = mongo.db(process.env.MONGODB_DATABASE || "notification");
  await db.collection("message_inbox").createIndex({ messageId: 1 }, { unique: true, sparse: true });
  await db.collection("driver_offer_attempts").createIndex({ commandId: 1 }, { unique: true });
  await db.collection("message_outbox").createIndex({ "headers.message_id": 1 }, { unique: true, sparse: true });
  await db.collection("notification_history").createIndex({ at: -1 });
  await db.collection("driver_offer_attempts").createIndex({ driverId: 1, decision: 1 });
  await db.collection("message_outbox").createIndex({ publishedAt: 1, claimedAt: 1, _id: 1 });
  setOfferCollection(db.collection("driver_offer_attempts"));
  setHistoryQuery(() => recentHistoryFromStore(db));
  return { mongo, db };
}

function recentHistoryFromStore(db) {
  return withStore("MongoDB find notification_history", async () => {
    const rows = await db.collection("notification_history").find({}).sort({ at: -1 }).limit(RECENT_NOTIFICATION_LIMIT).toArray();
    return rows.reverse().map((row) => ({
      routingKey: row.routingKey,
      payload: row.payload,
      at: row.at instanceof Date ? row.at.toISOString() : row.at,
    }));
  });
}

function wireOfferPublisher(ch, exchange, db) {
  setPublishOfferResult(async (offer, result) => {
    if (db) {
      await enqueueOfferResult(db, offer, result);
      return;
    }
    await publishOfferResult(ch, exchange, offer, result);
  });
}

function drainOutbox(ch, exchange, db) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await publishUnpublished(ch, exchange, db); }
    catch (err) { console.error("outbox publish", err); }
    finally { busy = false; }
  }, OUTBOX_POLL_MS);
  timer.unref();
}

async function bindConsumers(ch, mongo, db, exchange) {
  const dlx = process.env.AMQP_DLX || "refmsbench.dlx";
  for (const key of ROUTING_KEYS) {
    const q = `refmsbench.notification-service.${key}`;
    await ch.assertQueue(q, { durable: true, deadLetterExchange: dlx });
    await ch.bindQueue(q, exchange, key);
    await ch.prefetch(CONSUMER_PREFETCH);
    await ch.consume(q, (msg) => {
      handleDelivery(ch, mongo, db, exchange, key, msg).catch((err) => console.error("consume", key, err));
    });
  }
}

async function storeAndBrokerReady(mongo, ch) {
  if (process.env.MONGODB_URL) {
    if (!mongo) return false;
    await mongo.db().command({ ping: 1 });
  }
  if (process.env.AMQP_URL && (!ch || ch.connection?.closing)) return false;
  return true;
}

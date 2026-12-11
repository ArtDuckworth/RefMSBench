import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import amqp from "amqplib";
import { insertAuthorization } from "../src/authorize/shared.js";
import { dispatchAuthorizations } from "../src/outbox.js";

test("real PostgreSQL/broker: atomic authorization, restart, failed confirm, ambiguous delivery", { skip: !process.env.RECOVERY_DATABASE_URL }, async () => {
  const config = { connectionString: process.env.RECOVERY_DATABASE_URL };
  let pool = new pg.Pool(config);
  const connection = await amqp.connect(process.env.RECOVERY_AMQP_URL);
  const channel = await connection.createConfirmChannel();
  const id = `recovery-${randomUUID()}`;
  const exchange = id;
  await channel.assertExchange(exchange, "topic", { durable: false, autoDelete: true });
  const { queue } = await channel.assertQueue("", { exclusive: true });
  await channel.bindQueue(queue, exchange, "payment.events");
  const event = { exchange, payload: { eventId: id, eventType: "payment.authorized" }, tp: { traceId: "1".repeat(32) }, spanId: "2".repeat(16), runId: id, corr: id, eventId: id };
  const sql = "INSERT INTO payment.authorizations (authorization_id, passenger_id, ride_id, payment_method_id, amount_cents, currency, status) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (authorization_id) DO NOTHING RETURNING authorization_id";
  try {
    await assert.rejects(insertAuthorization(pool, [id + "-bad", "p", id + "-bad", "pm", 1, "USD", "authorized"], sql, { ...event, eventId: null }));
    assert.equal((await pool.query("SELECT 1 FROM payment.authorizations WHERE authorization_id=$1", [id + "-bad"])).rowCount, 0);
    assert.equal(await insertAuthorization(pool, [id, "p", id, "pm", 1, "USD", "authorized"], sql, event), true);
    await pool.end(); pool = new pg.Pool(config); // no publisher state survives this restart boundary
    await assert.rejects(dispatchAuthorizations(pool, { publish() { throw new Error("broker unavailable"); } }));
    assert.equal((await pool.query("SELECT published_at FROM payment.outbox WHERE event_id=$1", [id])).rows[0].published_at, null);
    await pool.query("UPDATE payment.outbox SET claimed_at=NULL WHERE event_id=$1", [id]);
    const loseMark = { query(sql, args) { if (sql.startsWith("UPDATE payment.outbox SET published_at")) throw new Error("crash after publish"); return pool.query(sql, args); } };
    await assert.rejects(dispatchAuthorizations(loseMark, channel), /crash after publish/);
    await pool.query("UPDATE payment.outbox SET claimed_at=NULL WHERE event_id=$1", [id]);
    await dispatchAuthorizations(pool, channel);
    const first = await channel.get(queue, { noAck: true });
    const replay = await channel.get(queue, { noAck: true });
    assert.equal(first.properties.headers.message_id, id);
    assert.equal(replay.properties.headers.message_id, id);
    assert.equal(await insertAuthorization(pool, [id, "p", id, "pm", 1, "USD", "authorized"], sql, event), false);
    assert.equal((await pool.query("SELECT 1 FROM payment.outbox WHERE event_id=$1 AND published_at IS NOT NULL", [id])).rowCount, 1);
  } finally {
    await pool.query("DELETE FROM payment.outbox WHERE event_id=$1", [id]);
    await pool.query("DELETE FROM payment.authorizations WHERE authorization_id=$1", [id]);
    await pool.end(); await connection.close();
  }
});

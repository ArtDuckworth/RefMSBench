import { emitSpan, newSpanId, newTraceId, spanAls, withStore, SPAN_KIND_INTERNAL, SPAN_KIND_PRODUCER } from "../otel.js";
import { OUTBOX_CLAIM_LIMIT, OUTBOX_STALE_MS } from "./constants.js";

let confirms = Promise.resolve();

export async function publishConfirmed(ch, exchange, routingKey, payload, headers) {
  const run = confirms.then(async () => {
    ch.publish(exchange, routingKey, Buffer.from(JSON.stringify(payload)), { persistent: true, headers });
    if (typeof ch.waitForConfirms === "function") await ch.waitForConfirms();
  });
  confirms = run.catch(() => {});
  await run;
}

export async function publishUnpublished(ch, exchange, db) {
  for (const row of await claimOutbox(db)) await publishOutboxRow(ch, exchange, db, row);
}

async function claimOutbox(db) {
  const stale = new Date(Date.now() - OUTBOX_STALE_MS);
  const rows = [];
  for (let i = 0; i < OUTBOX_CLAIM_LIMIT; i += 1) {
    const row = await claimOutboxRow(db, stale);
    if (!row) break;
    rows.push(row);
  }
  return rows;
}

async function claimOutboxRow(db, stale) {
  const startMs = Date.now();
  const parent = spanAls.getStore() || {};
  let row;
  let result = "error";
  try {
    const claimed = await db.collection("message_outbox").findOneAndUpdate(
      {
        publishedAt: null,
        $or: [{ claimedAt: { $exists: false } }, { claimedAt: null }, { claimedAt: { $lt: stale } }],
      },
      { $set: { claimedAt: new Date() } },
      { sort: { _id: 1 }, returnDocument: "after" }
    );
    row = claimed && claimed.value !== undefined ? claimed.value : claimed;
    result = "ok";
    return row;
  } finally {
    // Empty successful polls are maintenance, not business work. Keep failures
    // and actual claims observable without a second query or idle root traces.
    if (row || result === "error") emitSpan({
      name: "MongoDB claim message_outbox", kind: SPAN_KIND_INTERNAL,
      traceId: parent.traceId || newTraceId(), spanId: newSpanId(),
      parentSpanId: parent.spanId, attributes: { result }, startMs,
    });
  }
}

async function publishOutboxRow(ch, exchange, db, row) {
  const startMs = Date.now();
  const attributes = { "messaging.destination": row.routingKey, result: "error" };
  if (row.routingKey === "driver.offer.result") {
    attributes["refmsbench.offer.command_id"] = row.payload?.commandId || row.headers?.command_id || "";
    attributes["refmsbench.offer.outcome"] = row.payload?.result || "";
  }
  try {
    await publishConfirmed(ch, exchange, row.routingKey, row.payload, row.headers);
    await spanAls.run({ traceId: row.traceId, spanId: row.spanId }, () =>
      withStore("MongoDB update message_outbox", () => db.collection("message_outbox").updateOne(
        { _id: row._id, publishedAt: null },
        { $set: { publishedAt: new Date() } }
      ))
    );
    attributes.result = "ok";
  } finally {
    emitSpan({
      name: `RabbitMQ publish ${row.routingKey}`,
      kind: SPAN_KIND_PRODUCER,
      traceId: row.traceId,
      spanId: row.spanId,
      parentSpanId: row.parentSpanId,
      attributes,
      startMs,
    });
  }
}

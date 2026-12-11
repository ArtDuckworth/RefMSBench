import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { flushTelemetry, spanAls } from "../src/otel.js";
import { handleDelivery } from "../src/consume/delivery.js";
import { listOpenOffers, setOfferCollection } from "../src/offers.js";
import { recordOfferDecision } from "../src/consume/decision.js";
import { publishUnpublished } from "../src/consume/outbox.js";

const traceId = "1234567890abcdef1234567890abcdef";
const parentId = "1234567890abcdef";
const traceparent = `00-${traceId}-${parentId}-01`;
const attributes = (span) => Object.fromEntries(span.attributes.map(({ key, value }) => [key, value.stringValue]));

async function capture(t) {
  const spans = [];
  const collector = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    for (const resource of body.resourceSpans) for (const scope of resource.scopeSpans) spans.push(...scope.spans);
    res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
  });
  await new Promise((resolve) => collector.listen(0, "127.0.0.1", resolve));
  const previous = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const previousMode = process.env.OTEL_SEMCONV_STABILITY_OPT_IN;
  process.env.OTEL_SEMCONV_STABILITY_OPT_IN = "http/dup,rpc/dup,messaging/dup";
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${collector.address().port}`;
  t.after(async () => {
    await flushTelemetry();
    if (previousMode === undefined) delete process.env.OTEL_SEMCONV_STABILITY_OPT_IN;
    else process.env.OTEL_SEMCONV_STABILITY_OPT_IN = previousMode;
    if (previous === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = previous;
    collector.closeAllConnections();
    await new Promise((resolve) => collector.close(resolve));
  });
  return spans;
}


async function waitSpans(spans, count) {
  const deadline = Date.now() + 2000;
  while (spans.length < count && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(spans.length, count);
}

test("business telemetry capture", async (t) => {
  const spans = await capture(t);

  for (const outcome of ["duplicate", "error"]) await t.test(`${outcome} delivery exports its consumer parent`, async (t) => {
    spans.length = 0;
    let action;
    const channel = { ack() { action = "ack"; }, nack() { action = "nack"; } };
    const failure = Object.assign(new Error("persist failed"), { code: outcome === "duplicate" ? 11000 : 42 });
    const mongo = { startSession: () => ({ async withTransaction(work) { await work(); }, async endSession() {} }) };
    const db = { collection: () => ({ async insertOne() { throw failure; }, async findOne() { return { messageId: "event" }; } }) };
    const msg = { content: Buffer.from('{"eventId":"event"}'), properties: { headers: { traceparent } }, fields: { redelivered: false } };
    await handleDelivery(channel, mongo, db, "topic", "ride.lifecycle", msg);
    await waitSpans(spans, 2);
    const parent = spans.find((span) => span.name === "RabbitMQ consume ride.lifecycle");
    const store = spans.find((span) => span.name === "MongoDB persist notification_history");
    assert.equal(action, outcome === "duplicate" ? "ack" : "nack");
    assert.equal(parent.traceId, traceId);
    assert.equal(parent.parentSpanId, parentId);
    assert.equal(attributes(parent).result, outcome);
    assert.equal(parent.status.code, outcome === "error" ? 2 : 0);
    assert.equal(store.traceId, parent.traceId);
    assert.equal(store.parentSpanId, parent.spanId);
  });
  
  await t.test("client offer reads and decisions retain their HTTP request parent", async (t) => {
    spans.length = 0;
    const offer = { commandId: "command", driverId: "driver", rideId: "ride", traceId, parentSpanId: parentId };
    const collection = { find() { return { async toArray() { return [offer]; } }; }, async findOne() { return offer; }, async updateOne() {}, async insertOne() {} };
    setOfferCollection(collection);
    t.after(() => setOfferCollection(null));
    const mongo = { startSession: () => ({ async withTransaction(work) { return work(); }, async endSession() {} }) };
    await spanAls.run({ traceId, spanId: parentId }, async () => {
      await listOpenOffers("driver");
      assert.deepEqual(await recordOfferDecision(mongo, { collection: () => collection }, "command", "driver", "accepted"), { result: "accepted" });
    });
    await waitSpans(spans, 2);
    assert.deepEqual(spans.map((span) => span.name).sort(), ["MongoDB find driver_offer_attempts", "MongoDB update driver_offer_attempts"]);
    for (const span of spans) {
      assert.equal(span.traceId, traceId);
      assert.equal(span.parentSpanId, parentId);
    }
  });

  await t.test("outbox claims export work and preserve publish and mark correlation", async () => {
    for (const wrapped of [false, true]) {
      spans.length = 0;
      let queries = 0;
      let published = 0;
      let marked = 0;
      const row = { _id: "row", routingKey: "driver.offer.result", payload: { commandId: "command", result: "accepted" },
        headers: { traceparent }, traceId, spanId: "abcdef0123456789", parentSpanId: parentId };
      const db = { collection: () => ({
        async findOneAndUpdate() { const value = queries++ === 0 ? row : null; return wrapped ? { value } : value; },
        async updateOne(filter) { marked++; assert.deepEqual(filter, { _id: row._id, publishedAt: null }); },
      }) };
      const channel = { publish() { published++; }, async waitForConfirms() {} };
      await spanAls.run({ traceId, spanId: parentId }, () => publishUnpublished(channel, "topic", db));
      await waitSpans(spans, 3);
      assert.equal(queries, 2);
      assert.equal(published, 1);
      assert.equal(marked, 1);
      assert.equal(spans.length, 3);
      const claim = spans.find((span) => span.name === "MongoDB claim message_outbox");
      const publish = spans.find((span) => span.name === "RabbitMQ publish driver.offer.result");
      const mark = spans.find((span) => span.name === "MongoDB update message_outbox");
      assert.equal(claim.traceId, traceId);
      assert.equal(claim.parentSpanId, parentId);
      assert.equal(attributes(claim).result, "ok");
      assert.equal(publish.traceId, traceId);
      assert.equal(publish.spanId, row.spanId);
      assert.equal(publish.parentSpanId, parentId);
      assert.equal(mark.traceId, traceId);
      assert.equal(mark.parentSpanId, publish.spanId);
    }
  });

  await t.test("failed outbox claims export an error span and propagate the failure", async () => {
    spans.length = 0;
    let queries = 0;
    const failure = new Error("database unavailable");
    const db = { collection: () => ({ async findOneAndUpdate() { queries++; throw failure; } }) };
    await assert.rejects(spanAls.run({ traceId, spanId: parentId }, () => publishUnpublished({}, "topic", db)), (err) => err === failure);
    await waitSpans(spans, 1);
    assert.equal(queries, 1);
    assert.equal(spans.length, 1);
    assert.equal(spans[0].name, "MongoDB claim message_outbox");
    assert.equal(spans[0].traceId, traceId);
    assert.equal(spans[0].parentSpanId, parentId);
    assert.equal(attributes(spans[0]).result, "error");
    assert.equal(spans[0].status.code, 2);
  });

  await t.test("empty outbox polls export no spans and perform one claim query", async () => {
    spans.length = 0;
    for (const empty of [null, { value: null }]) {
      let queries = 0;
      const db = { collection: () => ({ async findOneAndUpdate() { queries++; return empty; } }) };
      await publishUnpublished({}, "topic", db);
      assert.equal(queries, 1);
    }
    await flushTelemetry();
    assert.deepEqual(spans, []);
  });

  
});

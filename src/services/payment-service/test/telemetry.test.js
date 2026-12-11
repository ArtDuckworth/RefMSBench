import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { flushTelemetry, spanAls } from "../src/otel.js";
import { resolveEstimateFare } from "../src/authorize/shared.js";
import { consumeConfirm } from "../src/confirm/consume.js";
import { renderCommon } from "../src/catalog.js";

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

  await t.test("fare RPC exports success and failure status with propagated parent", async (t) => {
    spans.length = 0;
    for (const code of [0, 5, 14]) {
      let sent;
      const client = { ResolveFareEstimate(req, metadata, options, callback) {
        sent = metadata.get("traceparent")[0];
        if (code) callback(Object.assign(new Error("RPC unavailable"), { code }));
        else callback(null, { fareEstimateId: "fare", amountCents: 100, currency: "USD", valid: true });
      } };
      const work = () => resolveEstimateFare(client, "fare", "passenger", { corr: "corr", runId: "run", tp: { traceId }, spanId: parentId });
      if (code) await assert.rejects(spanAls.run({ traceId, spanId: parentId }, work), (error) => error.code === code);
      else await spanAls.run({ traceId, spanId: parentId }, work);
      await waitSpans(spans, { 0: 1, 5: 2, 14: 3 }[code]);
      const span = spans.at(-1);
      assert.equal(span.traceId, traceId);
      assert.equal(span.status.code, code === 0 ? 0 : 2);
      assert.equal(span.parentSpanId, parentId);
      assert.equal(sent, `00-${traceId}-${span.spanId}-01`);
      assert.equal(attributes(span)["rpc.response.status_code"], { 0: "OK", 5: "NOT_FOUND", 14: "UNAVAILABLE" }[code]);
    }
    assert.match(renderCommon("payment-service"), /refmsbench_grpc_client_requests_total\{[^}]*status_code="14"[^}]*\} 1/);
  });
  
  await t.test("failed confirmation retains the consumer parent of its datastore span", async (t) => {
    spans.length = 0;
    let consume;
    let nacked = false;
    const channel = { async assertQueue() {}, async bindQueue() {}, async prefetch() {}, async consume(queue, handler) { consume = handler; }, nack() { nacked = true; } };
    await consumeConfirm({ pool: { async query() { throw new Error("database unavailable"); } }, channel, exchange: "topic" });
    await consume({ content: Buffer.from(JSON.stringify({ authorizationId: "auth", rideId: "ride", passengerId: "passenger", amountCents: 100, currency: "USD" })), properties: { headers: { traceparent } }, fields: { redelivered: false } });
    await waitSpans(spans, 2);
    const parent = spans.find((span) => span.name === "RabbitMQ consume payment.confirm.command");
    const store = spans.find((span) => span.name === "Postgres select payment");
    assert.equal(nacked, true);
    assert.equal(parent.traceId, traceId);
    assert.equal(parent.parentSpanId, parentId);
    assert.equal(attributes(parent).result, "error");
    assert.equal(parent.status.code, 2);
    assert.equal(store.traceId, parent.traceId);
    assert.equal(store.parentSpanId, parent.spanId);
    assert.equal(attributes(store).result, "error");
  });
  
  await t.test("failed broker publication exports both failed producer and consumer spans", async (t) => {
    spans.length = 0;
    let consume;
    const channel = { async assertQueue() {}, async bindQueue() {}, async prefetch() {}, async consume(queue, handler) { consume = handler; }, nack() {}, publish() { throw new Error("broker unavailable"); } };
    await consumeConfirm({ pool: null, channel, exchange: "topic" });
    await consume({ content: Buffer.from(JSON.stringify({ authorizationId: "auth", rideId: "ride", passengerId: "passenger", amountCents: 100, currency: "USD" })), properties: { headers: { traceparent } }, fields: { redelivered: false } });
    await waitSpans(spans, 2);
    const parent = spans.find((span) => span.name === "RabbitMQ consume payment.confirm.command");
    const published = spans.find((span) => span.name === "RabbitMQ publish payment.result");
    assert.equal(attributes(parent).result, "error");
    assert.equal(parent.status.code, 2);
    assert.equal(attributes(published).result, "error");
    assert.equal(published.parentSpanId, parent.spanId);
  });
  
});

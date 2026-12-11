import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { flushTelemetry, spanAls } from "../src/otel.js";
import { createPublicServer } from "../src/public.js";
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

  await t.test("upstream connection failure exports a failed HTTP client under its 503 server span", async (t) => {
    spans.length = 0;
    const logs = [];
    t.mock.method(console, "log", (line) => logs.push(JSON.parse(line)));
    const previous = process.env.IDENTITY_SERVICE_URL;
    const probe = http.createServer();
    await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const closedPort = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    process.env.IDENTITY_SERVICE_URL = `http://127.0.0.1:${closedPort}`;
    const server = createPublicServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(async () => {
      if (previous === undefined) delete process.env.IDENTITY_SERVICE_URL;
      else process.env.IDENTITY_SERVICE_URL = previous;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", traceparent }, body: "{}" });
    assert.equal(response.status, 503);
    assert.equal(logs.at(-1).level, "error");
    assert.equal(logs.at(-1)["error.type"], "status_503");
    assert.equal(logs.at(-1).trace_id, traceId);
    await response.text();
    await waitSpans(spans, 2);
    const parent = spans.find((span) => span.kind === 2);
    const client = spans.find((span) => span.kind === 3);
    assert.equal(parent.traceId, traceId);
    assert.equal(parent.parentSpanId, parentId);
    assert.equal(attributes(parent)["http.response.status_code"], "503");
    assert.equal(client.traceId, parent.traceId);
    assert.equal(client.parentSpanId, parent.spanId);
    assert.equal(client.status.code, 2);
    assert.equal(parent.status.code, 2);
    assert.equal(attributes(client)["http.response.status_code"], "0");
    assert.equal(attributes(client)["error.type"], "ECONNREFUSED");
    assert.match(renderCommon("api-gateway"), /refmsbench_http_client_requests_total\{[^}]*status_code="0"[^}]*\} 1/);
  });
  
});

import { createExporter } from "./otlp.js";
import crypto from "node:crypto";
import os from "node:os";
import { exportedAttributes, logJson, otlpExportFailure, recordSpan, spanStatus, skipAdminSpan, spanAls } from "./catalog.js";

export { logJson, spanAls } from "./catalog.js";
export const SPAN_KIND_INTERNAL = 1;

const NANOS_PER_MS = 1000000n;
const TRACE_ID_BYTES = 16;
export const SPAN_ID_BYTES = 8;
export const SPAN_KIND_SERVER = 2;
export const SPAN_KIND_CLIENT = 3;
export const SPAN_KIND_PRODUCER = 4;
export const SPAN_KIND_CONSUMER = 5;

export function newSpanId() {
  return crypto.randomBytes(SPAN_ID_BYTES).toString("hex");
}

export function newTraceId() {
  return crypto.randomBytes(TRACE_ID_BYTES).toString("hex");
}

function attribute(key, value) {
  return { key, value: { stringValue: String(value) } };
}

function resourceAttributes() {
  const env = process.env;
  return [
    attribute("service.name", env.SERVICE_NAME || "notification-service"),
    attribute("service.version", env.SERVICE_VERSION || "0.1.0"),
    attribute("service.instance.id", env.SERVICE_INSTANCE_ID || os.hostname()),
    attribute("deployment.environment", env.DEPLOYMENT_ENVIRONMENT || "local"),
    attribute("refmsbench.topology.version", env.TOPOLOGY_VERSION || "v1"),
    attribute("refmsbench.run.id", env.RUN_ID || ""),
    attribute("refmsbench.scenario.id", env.SCENARIO_ID || ""),
    attribute("refmsbench.sampling.mode", env.SAMPLING_MODE || "baseline"),
  ];
}

const exporter = createExporter(otlpExportFailure);
export const flushTelemetry = () => exporter.flush();
process.once("SIGTERM", async () => { await flushTelemetry(); process.exit(0); });

export function emitSpan({ name, metricName = name, kind, traceId, spanId, parentSpanId, attributes, startMs, endMs }, defaultKind = SPAN_KIND_SERVER) {
  if (skipAdminSpan(name)) return;
  const ended = endMs ?? Date.now();
  recordSpan({ name: metricName, kind, attributes, startMs, endMs: ended });
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint) return;

  const span = {
    traceId, spanId, parentSpanId: parentSpanId || undefined, name, kind: kind || defaultKind,
    startTimeUnixNano: (BigInt(startMs ?? ended) * NANOS_PER_MS).toString(),
    endTimeUnixNano: (BigInt(ended) * NANOS_PER_MS).toString(),
    status: spanStatus(kind, attributes),
    attributes: Object.entries(exportedAttributes(name, attributes)).map(([key, value]) => attribute(key, value)),
  };
  const scopeSpans = [{ scope: { name: "refmsbench" }, spans: [span] }];
  exporter.send(endpoint, JSON.stringify({ resourceSpans: [{ resource: { attributes: resourceAttributes() }, scopeSpans }] }));
}

export function readTraceparent(header) {
  const match = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(String(header || ""));
  if (!match || /^0+$/.test(match[1]) || /^0+$/.test(match[2])) return null;
  return { traceId: match[1], parentSpanId: match[2] };
}

export function parseTraceparent(header) {
  return readTraceparent(header) || { traceId: newTraceId(), parentSpanId: "" };
}

export async function withHttpSpan(req, res, route, corr, fn) {
  const tp = parseTraceparent(req.headers.traceparent);
  const spanId = newSpanId();
  const startMs = Date.now();
  try {
    return await spanAls.run({ traceId: tp.traceId, spanId, corr }, fn);
  } finally {
    const status = res.headersSent ? res.statusCode : 500;
    emitSpan({
      name: `HTTP ${req.method} ${route}`,
      kind: SPAN_KIND_SERVER,
      traceId: tp.traceId,
      spanId,
      parentSpanId: tp.parentSpanId,
      attributes: { "http.status_code": String(status), "http.method": req.method, "url.path": route },
      startMs,
    });
    const fields = {
      message: `${req.method} ${route} ${status}`,
      operation: route,
      trace_id: tp.traceId,
      span_id: spanId,
      correlation_id: corr,
    };
    if (status >= 500) {
      fields.level = "error";
      fields["error.type"] = `status_${status}`;
    }
    logJson(fields);
  }
}

export async function withStore(name, fn) {
  const parent = spanAls.getStore() || {};
  const startMs = Date.now();
  const spanId = newSpanId();
  const traceId = parent.traceId || newTraceId();
  let result = "error";
  try {
    const value = await fn();
    result = "ok";
    return value;
  } finally {
    emitSpan({ name, kind: SPAN_KIND_INTERNAL, traceId, spanId, parentSpanId: parent.spanId, attributes: { result }, startMs });
  }
}

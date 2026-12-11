import { newSpanId, newTraceId } from "./spans.js";
export { emitSpan, flushTelemetry, logJson, readTraceparent as parseTraceparent,
  spanAls, SPAN_KIND_CLIENT, SPAN_KIND_SERVER } from "./spans.js";

export function newIds() {
  return { traceId: newTraceId(), spanId: newSpanId() };
}

export function traceparent(traceId, spanId) {
  return `00-${traceId}-${spanId}-01`;
}

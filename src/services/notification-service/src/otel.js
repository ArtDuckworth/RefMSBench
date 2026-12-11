import { emitSpan as emit, SPAN_KIND_CONSUMER } from "./spans.js";
export { flushTelemetry, logJson, newSpanId, newTraceId, parseTraceparent, spanAls, withHttpSpan, withStore,
  SPAN_ID_BYTES, SPAN_KIND_CONSUMER, SPAN_KIND_INTERNAL, SPAN_KIND_PRODUCER, SPAN_KIND_SERVER } from "./spans.js";

export function emitSpan(span) {
  return emit(span, SPAN_KIND_CONSUMER);
}

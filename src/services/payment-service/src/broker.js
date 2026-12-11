import { emitSpan, newSpanId, SPAN_KIND_PRODUCER } from "./otel.js";
import { domainId } from "./ids.js";

let confirms = Promise.resolve();

export async function publish(ch, exchange, routingKey, payload, headers) {
  if (!ch) return;
  const run = confirms.then(async () => {
    ch.publish(exchange, routingKey, Buffer.from(JSON.stringify(payload)), { persistent: true, headers });
    if (typeof ch.waitForConfirms === "function") await ch.waitForConfirms();
  });
  confirms = run.catch(() => {});
  await run;
}

export function messagingHeaders({ traceId, spanId, runId, corr, eventId, commandId }) {
  const headers = {
    traceparent: `00-${traceId}-${spanId}-01`,
    run_id: runId,
    correlation_id: corr,
    message_id: eventId || commandId || "",
  };
  if (eventId !== undefined) headers.event_id = eventId;
  if (commandId !== undefined) headers.command_id = commandId;
  return headers;
}

export async function publishAuthorized({ channel, exchange, payload, tp, spanId, runId, corr, eventId }) {
  const pubSpan = newSpanId();
  const startMs = Date.now();
  let result = "error";
  try {
    await publish(
      channel,
      exchange,
      "payment.events",
      payload,
      messagingHeaders({ traceId: tp.traceId, spanId: pubSpan, runId, corr, eventId })
    );
    result = "ok";
  } finally {
    emitSpan({
      name: "RabbitMQ publish payment.events",
      kind: SPAN_KIND_PRODUCER,
      traceId: tp.traceId,
      spanId: pubSpan,
      parentSpanId: spanId,
      attributes: { result, "messaging.destination": "payment.events" },
      startMs,
    });
  }
}

export function authorizationFromRow(row, extra = {}) {
  return {
    authorizationId: row.authorization_id,
    passengerId: row.passenger_id,
    amountCents: row.amount_cents,
    currency: row.currency,
    status: row.status,
    ...extra,
  };
}

export { domainId };

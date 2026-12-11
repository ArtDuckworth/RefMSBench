import { emitSpan, newSpanId, parseTraceparent, spanAls, SPAN_KIND_CONSUMER, SPAN_KIND_PRODUCER } from "../otel.js";
import { logJson } from "../catalog.js";
import { domainId, messagingHeaders, publish } from "../broker.js";
import { LOCAL_CORRELATION_ID } from "../http.js";
import { confirmAuthorization } from "./authorization.js";

const CONSUMER_PREFETCH = 16;

export async function consumeConfirm({ pool, channel, exchange }) {
  if (!channel) return;
  const dlx = process.env.AMQP_DLX || "refmsbench.dlx";
  const q = "refmsbench.payment-service.payment.confirm.command";
  await channel.assertQueue(q, { durable: true, deadLetterExchange: dlx });
  await channel.bindQueue(q, exchange, "payment.confirm.command");
  await channel.prefetch(CONSUMER_PREFETCH);
  await channel.consume(q, (msg) => {
    return handleConfirm(channel, exchange, pool, msg).catch((err) => failConfirm(channel, msg, parseTraceparent(""), "", "", err));
  });
}

async function handleConfirm(channel, exchange, pool, msg) {
  if (!msg) return;
  const tp = parseTraceparent(header(msg, "traceparent"));
  const spanId = newSpanId();
  const consumeStart = Date.now();
  const corr = header(msg, "correlation_id") || LOCAL_CORRELATION_ID;
  const runId = header(msg, "run_id") || process.env.RUN_ID || "";
  let outcome = "error";
  try {
    const payload = JSON.parse(msg.content.toString());
    const result = await spanAls.run({ traceId: tp.traceId, spanId, corr }, () => confirmAuthorization(pool, payload));
    try {
      if (result.publish) await publishConfirmResults(channel, exchange, payload, result, tp, spanId, runId, corr);
      channel.ack(msg);
      outcome = "ok";
    } catch (err) {
      failConfirm(channel, msg, tp, spanId, corr, err, true);
    }
  } catch (err) {
    failConfirm(channel, msg, tp, spanId, corr, err);
  } finally {
    noteConfirm(tp, spanId, corr, consumeStart, outcome);
  }
}

function noteConfirm(tp, spanId, corr, consumeStart, result) {
  emitSpan({
    name: "RabbitMQ consume payment.confirm.command",
    kind: SPAN_KIND_CONSUMER,
    traceId: tp.traceId,
    spanId,
    parentSpanId: tp.parentSpanId,
    attributes: { "messaging.destination": "payment.confirm.command", result },
    startMs: consumeStart,
  });
  logJson({
    message: "payment.confirm.command",
    operation: "payment.confirm",
    trace_id: tp.traceId,
    span_id: spanId,
    correlation_id: corr,
  });
}

async function publishConfirmResults(channel, exchange, payload, result, tp, spanId, runId, corr) {
  const eventId = "evt_" + domainId("payment-confirm", payload.authorizationId || payload.commandId || "");
  await publishResult(channel, exchange, "payment.result", {
    commandId: payload.commandId,
    rideId: payload.rideId,
    status: result.status,
  }, { traceId: tp.traceId, runId, corr, commandId: payload.commandId || "" }, tp.traceId, spanId);
  await publishResult(channel, exchange, "payment.events", {
    eventId,
    rideId: payload.rideId,
    passengerId: payload.passengerId,
    authorizationId: payload.authorizationId,
    eventType: result.status === "confirmed" ? "payment.confirmed" : "payment.failed",
  }, { traceId: tp.traceId, runId, corr, eventId }, tp.traceId, spanId);
}

async function publishResult(channel, exchange, routingKey, payload, headerArgs, traceId, parentSpanId) {
  const pubSpan = newSpanId();
  const pubStart = Date.now();
  let result = "error";
  try {
    await publish(channel, exchange, routingKey, payload, messagingHeaders({ ...headerArgs, spanId: pubSpan }));
    result = "ok";
  } finally {
    emitSpan({
      name: `RabbitMQ publish ${routingKey}`,
      kind: SPAN_KIND_PRODUCER,
      traceId,
      spanId: pubSpan,
      parentSpanId,
      attributes: { result, "messaging.destination": routingKey },
      startMs: pubStart,
    });
  }
}

function failConfirm(channel, msg, tp, spanId, corr, err, forceRequeue = false) {
  const requeue = forceRequeue || !msg.fields.redelivered;
  logJson({
    level: "error",
    message: requeue ? "payment.confirm.command requeued" : "payment.confirm.command dead-lettered",
    operation: "payment.confirm",
    trace_id: tp.traceId,
    span_id: spanId,
    correlation_id: corr,
    "error.type": err?.name || "Error",
  });
  channel.nack(msg, false, requeue);
}

function header(msg, name) {
  const v = msg.properties.headers?.[name];
  if (!v) return "";
  return Buffer.isBuffer(v) ? v.toString() : String(v);
}

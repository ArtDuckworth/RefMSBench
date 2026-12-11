import { emitSpan, newSpanId, parseTraceparent, spanAls, SPAN_KIND_CONSUMER } from "../otel.js";
import { logJson } from "../catalog.js";
import { rememberNotification } from "../offers.js";
import { dispatchedTotal } from "../metrics.js";
import { header } from "./header.js";
import { persistDelivery } from "./persist.js";
import { handleOfferCommand, offerDocs } from "./offers.js";

export async function handleDelivery(ch, mongo, db, exchange, key, msg) {
  if (!msg) return;
  const consumeStart = Date.now();
  const tp = parseTraceparent(header(msg, "traceparent"));
  const spanId = newSpanId();
  let payload = {};
  let simulatedOffer = null;
  let result = "error";
  try {
    payload = JSON.parse(msg.content.toString());
    const messageId = deliveryId(msg, payload);
    if (!messageId) {
      result = "rejected";
      ch.nack(msg, false, false);
      return;
    }
    const docs = offerDocs(key, msg, payload, tp, spanId, db);
    simulatedOffer = docs.simulatedOffer;
    const persisted = await spanAls.run({ traceId: tp.traceId, spanId }, () =>
      persistDelivery(mongo, db, { key, payload, messageId, eventId: header(msg, "event_id"), ...docs })
    );
    if (persisted.duplicate) {
      result = "duplicate";
      ch.ack(msg);
      return;
    }
    rememberNotification({ routingKey: key, payload, at: new Date().toISOString() });
    dispatchedTotal(key, "ok");
    if (key === "driver.offer.command") {
      await handleOfferCommand(ch, exchange, db, payload, tp, spanId, msg, docs.simulatedOffer);
      result = "ok";
      return;
    }
    ch.ack(msg);
    result = "ok";
  } catch (err) {
    failDelivery(ch, msg, key, tp, spanId, err);
  } finally {
    noteConsume(key, msg, payload, tp, spanId, consumeStart, simulatedOffer, result);
  }
}

function deliveryId(msg, payload) {
  return header(msg, "message_id") || header(msg, "event_id") || header(msg, "command_id") || payload.eventId || payload.commandId || "";
}

function noteConsume(key, msg, payload, tp, spanId, startMs, simulatedOffer, result) {
  const attributes = { "messaging.destination": key, result };
  if (key === "ride.lifecycle") {
    attributes["refmsbench.lifecycle.event_id"] = header(msg, "event_id") || "";
    attributes["refmsbench.lifecycle.event_type"] = payload?.eventType || "";
  }
  if (simulatedOffer) {
    attributes["refmsbench.offer.command_id"] = payload.commandId || "";
    attributes["refmsbench.offer.outcome"] = simulatedOffer;
  }
  emitSpan({
    name: `RabbitMQ consume ${key}`,
    kind: SPAN_KIND_CONSUMER,
    traceId: tp.traceId,
    spanId,
    parentSpanId: tp.parentSpanId,
    attributes,
    startMs,
  });
  logJson({
    message: key,
    operation: `notification.consume.${key}`,
    trace_id: tp.traceId,
    span_id: spanId,
    correlation_id: header(msg, "correlation_id"),
  });
}

function failDelivery(ch, msg, key, tp, spanId, err) {
  const requeue = !msg.fields.redelivered;
  logJson({
    level: "error",
    message: requeue ? `${key} requeued` : `${key} dead-lettered`,
    operation: `notification.consume.${key}`,
    trace_id: tp.traceId,
    span_id: spanId,
    correlation_id: header(msg, "correlation_id"),
    "error.type": err?.name || "Error",
  });
  ch.nack(msg, false, requeue);
}

import { emitSpan, newSpanId, SPAN_KIND_INTERNAL, SPAN_KIND_PRODUCER } from "../otel.js";
import { isClientOfferMode, simulateOffer, storeClientOffer } from "../offers.js";
import { offerResult } from "../metrics.js";
import { header } from "./header.js";
import { publishConfirmed } from "./outbox.js";

export function offerContext(msg, payload, tp, spanId) {
  return {
    commandId: payload.commandId,
    rideId: payload.rideId,
    driverId: payload.driverId,
    expiresAt: payload.expiresAt,
    traceId: tp.traceId,
    parentSpanId: spanId,
    runId: header(msg, "run_id"),
    correlationId: header(msg, "correlation_id"),
  };
}

export function offerDocs(key, msg, payload, tp, spanId, db) {
  if (key !== "driver.offer.command") return { offerDoc: null, outboxDoc: null, simulatedOffer: null };
  if (isClientOfferMode()) return { offerDoc: offerContext(msg, payload, tp, spanId), outboxDoc: null, simulatedOffer: null };
  const simulatedOffer = simulateOffer(payload.commandId);
  const outboxDoc = simulatedOffer !== "timeout" && db ? offerResultOutbox(offerContext(msg, payload, tp, spanId), simulatedOffer) : null;
  return { offerDoc: null, outboxDoc, simulatedOffer };
}

export async function handleOfferCommand(ch, exchange, db, payload, tp, spanId, msg, simulatedOffer = null) {
  if (isClientOfferMode()) {
    if (!db) {
      await storeClientOffer(payload, tp, spanId, {
        runId: header(msg, "run_id"),
        correlationId: header(msg, "correlation_id"),
      });
    }
    ch.ack(msg);
    return;
  }
  const result = simulatedOffer;
  if (result) offerResult(result);
  if (!result) {
    ch.ack(msg);
    return;
  }
  if (result === "timeout") {
    emitSpan({
      name: "driver offer expired",
      kind: SPAN_KIND_INTERNAL,
      traceId: tp.traceId,
      spanId: newSpanId(),
      parentSpanId: spanId,
      attributes: { "refmsbench.offer.command_id": payload.commandId || "", "refmsbench.offer.outcome": result },
      startMs: Date.now(),
    });
  } else if (!db) {
    await publishOfferResult(ch, exchange, offerContext(msg, payload, tp, spanId), result);
  }
  ch.ack(msg);
}

export function offerResultHeaders(offer, spanId) {
  if (!offer.commandId) throw new Error("offer result without commandId");
  return {
    traceparent: `00-${offer.traceId}-${spanId}-01`,
    run_id: offer.runId,
    correlation_id: offer.correlationId,
    message_id: `offer-result:${offer.commandId}`,
    command_id: offer.commandId,
  };
}

export function offerResultOutbox(offer, result) {
  const pubSpan = newSpanId();
  return {
    routingKey: "driver.offer.result",
    payload: { commandId: offer.commandId, rideId: offer.rideId, driverId: offer.driverId, result },
    headers: offerResultHeaders(offer, pubSpan),
    spanId: pubSpan,
    traceId: offer.traceId,
    parentSpanId: offer.parentSpanId,
    publishedAt: null,
    at: new Date(),
  };
}

export async function enqueueOfferResult(db, offer, result) {
  await db.collection("message_outbox").insertOne(offerResultOutbox(offer, result));
}

export async function publishOfferResult(ch, exchange, offer, result) {
  const pubSpan = newSpanId();
  const startMs = Date.now();
  let publishOutcome = "error";
  try {
    await publishConfirmed(ch, exchange, "driver.offer.result", {
      commandId: offer.commandId,
      rideId: offer.rideId,
      driverId: offer.driverId,
      result,
    }, offerResultHeaders(offer, pubSpan));
    publishOutcome = "ok";
  } finally {
    emitSpan({
      name: "RabbitMQ publish driver.offer.result",
      kind: SPAN_KIND_PRODUCER,
      traceId: offer.traceId,
      spanId: pubSpan,
      parentSpanId: offer.parentSpanId,
      attributes: { result: publishOutcome, "messaging.destination": "driver.offer.result", "refmsbench.offer.command_id": offer.commandId || "", "refmsbench.offer.outcome": result },
      startMs,
    });
  }
}

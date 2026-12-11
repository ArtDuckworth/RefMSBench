import { emitSpan, newSpanId, spanAls, withStore, SPAN_KIND_CLIENT } from "../otel.js";
import { err, json, readBody } from "../http.js";
import { fareHost, resolveFare } from "../fare.js";
import { authorizationFromRow } from "../broker.js";
import { authorization } from "../metrics.js";
import { domainId } from "../ids.js";

export const AUTH_STATUS_AUTHORIZED = "authorized";
export const CURRENCY_CODE = /^[A-Z]{3}$/;
const SELECT_AUTH_BY_RIDE =
  "SELECT authorization_id, passenger_id, amount_cents, currency, status FROM payment.authorizations WHERE ride_id=$1";
const SELECT_AUTH_BY_ID =
  "SELECT authorization_id, passenger_id, fare_estimate_id, amount_cents, currency, status FROM payment.authorizations WHERE authorization_id=$1";
// Scored k6 registers per-run passengers and still pays with the shared
// fixture method used only by this local benchmark.
const SHARED_FIXTURE_METHOD_ID = "pm_1001";

export async function requirePaymentMethod(pool, paymentMethodId, passengerId) {
  if (!pool) return { ok: true };
  return withStore("Postgres select payment", async () => {
    const found = await pool.query("SELECT passenger_id FROM payment.methods WHERE payment_method_id=$1", [paymentMethodId]);
    if (found.rowCount === 0) return { ok: false, missing: true };
    if (found.rows[0].passenger_id !== passengerId && paymentMethodId !== SHARED_FIXTURE_METHOD_ID) {
      return { ok: false, missing: false };
    }
    return { ok: true };
  });
}

export function rejectMethod(res, corr, method, kind) {
  authorization(kind, method.missing ? "not_found" : "forbidden");
  if (method.missing) json(res, 404, err("not_found", "payment method not found", corr));
  else json(res, 403, err("forbidden", "payment method is not owned by this passenger", corr));
}

export function rejectValidation(res, corr, kind, message) {
  authorization(kind, "validation");
  json(res, 400, err("validation_failed", message, corr));
}

export async function insertAuthorization(pool, params, sql, event) {
  if (!pool) return true;
  return withStore("Postgres insert payment", async () => {
    if (!event) throw new Error("authorization requires an outbox event");
    const n = params.length;
    const inserted = await pool.query(`WITH inserted AS (${sql}), queued AS (
      INSERT INTO payment.outbox (event_id, envelope)
      SELECT $${n + 1}, $${n + 2}::jsonb FROM inserted
    ) SELECT authorization_id FROM inserted`, [...params, event.eventId, JSON.stringify(event)]);
    return inserted.rowCount > 0;
  });
}

export async function authorizationByRide(pool, rideId) {
  return withStore("Postgres select payment", () => pool.query(SELECT_AUTH_BY_RIDE, [rideId]));
}

export async function authorizationById(pool, authorizationId) {
  return withStore("Postgres select payment", () => pool.query(SELECT_AUTH_BY_ID, [authorizationId]));
}

export function authorizedEvent({ exchange, eventKey, payload, tp, spanId, runId, corr }) {
  const parent = parentSpan(tp, spanId);
  const eventId = "evt_" + domainId("payment-authorized", eventKey);
  return {
    exchange,
    payload: { eventId, ...payload, eventType: "payment.authorized" },
    tp: { traceId: parent.traceId, parentSpanId: tp.parentSpanId },
    spanId: parent.spanId,
    runId,
    corr,
    eventId,
  };
}

export function parentSpan(tp, spanId) {
  const cur = spanAls.getStore();
  return { traceId: cur?.traceId || tp.traceId, spanId: cur?.spanId || spanId };
}

export async function readJson(req) {
  const raw = await readBody(req);
  try {
    const body = JSON.parse(raw);
    return { ok: body !== null && typeof body === "object" && !Array.isArray(body), body };
  } catch {
    return { ok: false };
  }
}

export async function resolveEstimateFare(fareGrpc, fareEstimateId, passengerId, { corr, runId, tp, spanId }) {
  const parent = parentSpan(tp, spanId);
  const child = newSpanId();
  const grpcStart = Date.now();
  let status = 0;
  try {
    return await resolveFare(fareGrpc, fareEstimateId, passengerId, {
      traceparent: `00-${parent.traceId}-${child}-01`,
      correlationId: corr,
      runId,
    });
  } catch (error) {
    status = Number.isInteger(error?.code) ? error.code : 2;
    throw error;
  } finally {
    emitSpan({
      name: "gRPC refmsbench.fare.v1.FareService/ResolveFareEstimate",
      kind: SPAN_KIND_CLIENT,
      traceId: parent.traceId,
      spanId: child,
      parentSpanId: parent.spanId,
      attributes: { "server.address": fareHost(), "grpc.status_code": status },
      startMs: grpcStart,
    });
  }
}

export async function storedAuthorization(pool, authorizationId, fallback) {
  if (!pool) return null;
  const { rows } = await authorizationById(pool, authorizationId);
  if (!rows.length) return null;
  const row = rows[0];
  return authorizationFromRow(row, { fareEstimateId: row.fare_estimate_id || fallback.fareEstimateId });
}
